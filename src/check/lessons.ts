/**
 * The `lessons` rule: every lesson in `docs/lessons/` is held by a rule, or
 * says why none can hold it and when to look again. A lesson file has the
 * frontmatter
 *
 * - `type: Lesson`, `kind` (one of `LESSON_KINDS`) and `scope` (`generic`,
 *   `template`, `cluster` or `app`), and either
 * - `enforced_by`: the rules that hold it, each a repo-relative file that
 *   must exist (not a directory, and no doc: nothing under `docs/lessons/`,
 *   no `.md` under `docs/`), `<path>#<text>` whose file must contain the
 *   text (a rule id in a config, a test name), or a pull request (`#12`,
 *   `repo#12`, `owner/repo#12`, its URL) whose rule is not merged yet; or
 * - `not_enforced: true` with a `reason` of at least three words and a
 *   `recheck` date (`YYYY-MM-DD`, UTC) that has not passed and lies at most
 *   a year ahead.
 *
 * So a rule that is deleted later, or loses the text its lesson names,
 * takes the lesson red with it, and a lesson no rule could hold is looked at
 * again. The text match is a substring: name text that occurs only where
 * the rule is defined, not in a comment or a test name elsewhere. A pull
 * request cannot be checked without the network: a lesson naming one needs
 * a `date`, and once that date is `PULL_REQUEST_DAYS` days old the rule
 * warns to replace the pull request with the rule's path, since a merged
 * pull request proves nothing about the rule staying. `loopfactory lessons
 * --open` asks GitHub which are still open and which are merged.
 *
 * At `check.lint: 'warn'` the findings are printed as warnings; an agent's
 * run is always `error` (`effectiveLint`). Pure code: it reads the files,
 * never the network.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';
import { readFrontmatter } from '../frontmatter.ts';
import { isReason } from '../handoff/body-check.ts';
import type { LintLevel } from '../harness-config.ts';
import { effectiveLint } from '../toolchains/toolchain.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'lessons';
const LESSONS_DIR = 'docs/lessons';

/** What a lesson is about; the finding kinds of a review, plus the process and the tools. */
const LESSON_KINDS = [
  'boundary',
  'contract',
  'error-path',
  'async',
  'authz',
  'secret',
  'state',
  'test-gap',
  'perf',
  'a11y',
  'duplication',
  'naming',
  'docs',
  'process',
  'tooling',
  'other',
] as const;

/** Where the lesson's rule lives: the harness, the app template, the cluster, one app. */
const LESSON_SCOPES = ['generic', 'template', 'cluster', 'app'] as const;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PULL_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)$/;
/** Prose files that describe rules but hold none, at any depth. */
const PROSE_FILES = new Set(['readme.md', 'agents.md', 'claude.md']);
/** `#12`, `repo#12`, `owner/repo#12`: an entry whose text after `#` is a number names a pull request. */
const PULL_REF = /^((?:[\w-]+\/)?[\w.-]*)#\d+$/;
/** A lesson that names a pull request warns after this many days: replace it with the rule's path. */
const PULL_REQUEST_DAYS = 14;
/** A `recheck` date lies at most this many days ahead. */
const MAX_RECHECK_DAYS = 366;

export async function checkLessons(
  root: string,
  lint: LintLevel,
  env: Readonly<Record<string, string | undefined>>,
  today: string = new Date().toISOString().slice(0, 10),
): Promise<RuleResult> {
  const files = await lessonFiles(root);
  if (files === undefined)
    return { rule: RULE, findings: [], notices: [`no ${LESSONS_DIR}/`] };
  const lessons = await Promise.all(
    files.map(async (file) =>
      readLesson(root, file, await readFile(join(root, file), 'utf8'), today),
    ),
  );
  const findings = lessons.flatMap((lesson) => lesson.findings);
  const waiting = lessons.filter((lesson) => lesson.pullRequests.length > 0);
  const notices = [
    ...(waiting.length === 0
      ? []
      : [
          `${waiting.length} of ${lessons.length} lessons name a pull request for their rule; \`loopfactory lessons --open\` lists those not merged yet`,
        ]),
    ...lessons.flatMap((lesson) => lesson.warnings),
  ];
  if (effectiveLint(lint, env) === 'error')
    return { rule: RULE, findings, notices };
  return {
    rule: RULE,
    findings: [],
    notices: [
      ...notices,
      ...findings.map(
        (finding) => `warning: ${finding.file ?? ''}: ${finding.message}`,
      ),
    ],
  };
}

/** The lesson files of the repo, repo-relative and sorted; undefined without the directory. */
export async function lessonFiles(root: string): Promise<string[] | undefined> {
  let names: string[];
  try {
    names = await readdir(join(root, LESSONS_DIR));
  } catch {
    return undefined;
  }
  return names
    .filter(
      (name) =>
        name.endsWith('.md') && name !== 'index.md' && name !== 'log.md',
    )
    .toSorted()
    .map((name) => `${LESSONS_DIR}/${name}`);
}

/** One lesson file's findings and the pull requests its `enforced_by` names. */
export function readLesson(
  root: string,
  file: string,
  source: string,
  today: string,
): LessonFile {
  const finding = (message: string): Finding => ({ file, message });
  const { meta, error } = readFrontmatter(source);
  if (meta === undefined)
    return {
      file,
      findings: [finding(`the frontmatter does not parse: ${error ?? ''}`)],
      pullRequests: [],
      warnings: [],
    };
  const pullRequests = entriesOf(meta.enforced_by).filter(
    (entry): entry is string =>
      typeof entry === 'string' && isPullRequestRef(root, entry),
  );
  const problems = [
    ...fieldProblems(meta),
    ...enforcementProblems(root, meta, today),
    ...datedProblems(meta, pullRequests, today),
  ];
  return {
    file,
    findings: problems.map(finding),
    pullRequests,
    warnings: agedWarnings(file, meta, pullRequests, today),
  };
}

function fieldProblems(meta: Record<string, unknown>): string[] {
  const problems: string[] = [];
  if (typeof meta.type !== 'string' || meta.type.toLowerCase() !== 'lesson')
    problems.push(`a file in ${LESSONS_DIR}/ is a lesson: \`type: Lesson\``);
  if (!oneOf(meta.kind, LESSON_KINDS))
    problems.push(`\`kind\` is one of ${LESSON_KINDS.join(', ')}`);
  if (!oneOf(meta.scope, LESSON_SCOPES))
    problems.push(`\`scope\` is one of ${LESSON_SCOPES.join(', ')}`);
  return problems;
}

function enforcementProblems(
  root: string,
  meta: Record<string, unknown>,
  today: string,
): string[] {
  const enforced = meta.enforced_by !== undefined;
  const notEnforced = meta.not_enforced !== undefined;
  if (enforced && notEnforced)
    return [
      'a lesson has `enforced_by` or `not_enforced`, not both: keep the rule',
    ];
  if (enforced) {
    const entries = entriesOf(meta.enforced_by);
    if (entries.length === 0)
      return [
        '`enforced_by` is a path, `<path>#<text>` or a pull request, or a list of them',
      ];
    return entries.flatMap((entry) =>
      typeof entry === 'string' && entry.trim() !== ''
        ? entryProblems(root, entry)
        : [
            `enforced_by ${String(entry)}: an entry is a path, \`<path>#<text>\` or a pull request, as text`,
          ],
    );
  }
  if (notEnforced) return reasonProblems(meta, today);
  return [
    'the lesson names no rule: add `enforced_by` (the paths or pull requests of the rules that hold it), or `not_enforced: true` with a `reason` no rule can hold it and a `recheck` date',
  ];
}

/** What is wrong with one `enforced_by` entry; a pull request is not checked here. */
function entryProblems(root: string, entry: string): string[] {
  if (isPullRequestShape(root, entry))
    return pullNumber(entry) > 0
      ? []
      : [`enforced_by "${entry}": no pull request has the number 0`];
  const hash = entry.indexOf('#');
  const path = hash === -1 ? entry : entry.slice(0, hash);
  const text = hash === -1 ? undefined : entry.slice(hash + 1);
  if (
    path === '' ||
    isAbsolute(path) ||
    normalize(path).split(/[\\/]/).includes('..')
  )
    return [`enforced_by "${entry}": the path must be inside the repo`];
  const relative = normalize(path).replaceAll('\\', '/').toLowerCase();
  if (
    relative.startsWith(`${LESSONS_DIR}/`) ||
    (relative.startsWith('docs/') && relative.endsWith('.md')) ||
    PROSE_FILES.has(relative.split('/').at(-1) ?? '')
  )
    return [
      `enforced_by "${entry}": a doc holds no rule; name the check, lint config, test or skill that does`,
    ];
  const full = join(root, path);
  if (!existsSync(full))
    return [
      `enforced_by "${entry}": ${path} does not exist; the rule that held this lesson is gone, so restore it or name the rule that holds it now`,
    ];
  if (!statSync(full).isFile())
    return [
      `enforced_by "${entry}": ${path} is a directory; name the file that holds the rule`,
    ];
  if (text === undefined) return [];
  if (text === '') return [`enforced_by "${entry}": the text after # is empty`];
  return readFileSync(full, 'utf8').includes(text)
    ? []
    : [
        `enforced_by "${entry}": ${path} no longer contains "${text}"; the rule that held this lesson is gone, so restore it or name the rule that holds it now`,
      ];
}

function reasonProblems(
  meta: Record<string, unknown>,
  today: string,
): string[] {
  const problems: string[] = [];
  if (meta.not_enforced !== true)
    problems.push(
      '`not_enforced` is `true`; for a rule write `enforced_by` instead',
    );
  if (typeof meta.reason !== 'string' || !isReason(meta.reason))
    problems.push(
      '`not_enforced` needs a `reason` of at least three words why no rule can hold it',
    );
  const recheck = meta.recheck;
  if (typeof recheck !== 'string' || !isDate(recheck))
    problems.push(
      '`not_enforced` needs a `recheck` date (YYYY-MM-DD) to look again',
    );
  else if (recheck < today)
    problems.push(
      `the recheck date ${recheck} has passed: look again whether a rule can hold the lesson now, then write \`enforced_by\`, or a new reason and date`,
    );
  else if (recheck > addDays(today, MAX_RECHECK_DAYS))
    problems.push(
      `the recheck date ${recheck} is more than a year ahead: pick a date within ${MAX_RECHECK_DAYS} days`,
    );
  return problems;
}

/** A lesson that names a pull request needs a `date`, so its age can be told. */
function datedProblems(
  meta: Record<string, unknown>,
  pullRequests: readonly string[],
  today: string,
): string[] {
  if (pullRequests.length === 0) return [];
  if (typeof meta.date !== 'string' || !isDate(meta.date))
    return [
      '`enforced_by` names a pull request: give the lesson a `date` (YYYY-MM-DD), so its age can be told',
    ];
  return meta.date > today
    ? [
        `the date ${meta.date} lies after today: a lesson is dated when it was learned`,
      ]
    : [];
}

/** A warning per pull request named for `PULL_REQUEST_DAYS` days or more. */
function agedWarnings(
  file: string,
  meta: Record<string, unknown>,
  pullRequests: readonly string[],
  today: string,
): string[] {
  const date = meta.date;
  if (typeof date !== 'string' || !isDate(date)) return [];
  if (addDays(date, PULL_REQUEST_DAYS) > today) return [];
  return pullRequests.map(
    (ref) =>
      `warning: ${file}: enforced_by "${ref}" is a pull request named since ${date}: once it is merged, replace it with the path of the rule (see \`loopfactory lessons --open\`)`,
  );
}

/**
 * Whether an entry names a pull request: a URL, or `<name>#<number>` whose
 * name is no path of the repo and has no file extension (`src/a.ts#12` is
 * a path with text).
 */
function isPullRequestRef(root: string, entry: string): boolean {
  return isPullRequestShape(root, entry) && pullNumber(entry) > 0;
}

/** The number after `#` or `/pull/`. */
function pullNumber(entry: string): number {
  return Number(/(?:#|\/pull\/)(\d+)$/.exec(entry)?.[1] ?? 0);
}

/** Whether an entry is written as a pull request, whatever its number. */
function isPullRequestShape(root: string, entry: string): boolean {
  if (PULL_URL.test(entry)) return true;
  const name = PULL_REF.exec(entry)?.[1];
  if (name === undefined) return false;
  if (name === '') return true;
  return !/\.[a-z]{1,4}$/i.test(name) && !existsSync(join(root, name));
}

/** The entries of `enforced_by`, one or a list, as written. */
function entriesOf(value: unknown): unknown[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** `date` plus `days`, as `YYYY-MM-DD` in UTC. */
function addDays(date: string, days: number): string {
  const time = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
  return new Date(time).toISOString().slice(0, 10);
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
): value is T {
  return (
    typeof value === 'string' && (allowed as readonly string[]).includes(value)
  );
}

function isDate(text: string): boolean {
  const match = DATE.exec(text);
  if (match === null) return false;
  const [year, month, day] = [match[1], match[2], match[3]].map(Number);
  const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 0));
  return date.toISOString().slice(0, 10) === text;
}

export interface LessonFile {
  readonly file: string;
  readonly findings: readonly Finding[];
  /** The pull requests of `enforced_by`, as written. */
  readonly pullRequests: readonly string[];
  /** Warnings that do not fail: a pull request named for `PULL_REQUEST_DAYS` days or more. */
  readonly warnings: readonly string[];
}
