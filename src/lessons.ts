/**
 * `loopfactory lessons --open [--limit <n>]`: the lessons whose rule is not
 * merged yet. A `Lesson:` line or a `docs/lessons/` file may point at the
 * pull request of its rule while that pull request is still open, often in
 * another repository; this lists every such rule pull request that `gh`
 * does not report as merged, so none is forgotten and no merge has to wait
 * for another repository.
 *
 * It reads the `enforced_by` pull requests of `docs/lessons/*.md` and the
 * `→ rule:` pull requests of the `Lesson:` lines in the handoffs of the
 * repo's last `--limit` merged pull requests (default 100). `#12` means the
 * current repo, `repo#12` the current owner's `repo`, `owner/repo#12` and a
 * URL are taken as written.
 *
 * A merged pull request named in `docs/lessons/` is listed too: the
 * lesson should name the rule's path now, which `check` can keep checking.
 * Only pull requests count; an issue shows as `MISSING`.
 *
 * Exit codes: 0 listed (also when some are open); 1 `gh` failed (other
 * than a pull request it cannot find); 2 usage error.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Io } from './check.ts';
import { lessonFiles, readLesson } from './check/lessons.ts';
import { exec, isRecord } from './check/shared.ts';
import type { ExecResult } from './check/shared.ts';
import { lessonsOf } from './handoff/body-check.ts';
import { readSection } from './handoff/sections.ts';

const USAGE = 'usage: loopfactory lessons --open [--limit <n>]';
const DEFAULT_LIMIT = 100;
const PULL_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/;
/** What `gh` says for a number that is no pull request, or a repository it cannot see. */
const NOT_FOUND =
  /no pull requests? found|could not resolve to a pullrequest|could not resolve to a repository|not found/i;
const SHORT_REF = /^(?:(?:([\w.-]+)\/)?([\w.-]+))?#(\d+)$/;

export async function lessons(
  args: readonly string[],
  io: Io,
  root: string = process.cwd(),
  run: Gh = (ghArgs) =>
    exec(['gh', ...ghArgs], { cwd: root, env: process.env }),
): Promise<number> {
  const limit = parseArgs(args);
  if (limit === undefined) {
    io.error(USAGE);
    return 2;
  }
  try {
    const repo = await currentRepo(run);
    const merged = await mergedLessons(run, limit);
    const pending = [...(await fileLessons(root)), ...merged.lessons];
    const open: string[] = [];
    const replace: string[] = [];
    const states = new Map<string, Promise<string>>();
    for (const lesson of pending) {
      const target = resolveRef(lesson.ref, repo);
      if (target === undefined) {
        open.push(`UNKNOWN  ${lesson.ref}  ${lesson.text}  (${lesson.from})`);
        continue;
      }
      const key = `${target.repo}#${target.number}`;
      let state = states.get(key);
      if (state === undefined) {
        state = stateOf(run, target);
        states.set(key, state);
      }
      const known = await state;
      if (known === 'MERGED' && lesson.file)
        replace.push(
          `MERGED  ${key}  ${lesson.text}  (${lesson.from}): replace it with the rule's path`,
        );
      else if (known !== 'MERGED')
        open.push(`${known}  ${key}  ${lesson.text}  (${lesson.from})`);
    }
    for (const line of [...open, ...replace]) io.log(line);
    io.log(
      open.length === 0
        ? `every rule pull request of ${pending.length} lessons is merged`
        : `${open.length} of ${pending.length} lessons wait for their rule's pull request`,
    );
    io.log(
      `read docs/lessons/ and the handoffs of the last ${merged.scanned} merged pull requests (--limit ${limit}); an older handoff's lesson belongs in docs/lessons/`,
    );
    return 0;
  } catch (error) {
    io.error(
      `lessons: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

/** The `--limit`; undefined for a usage error. */
function parseArgs(args: readonly string[]): number | undefined {
  if (args[0] !== '--open') return undefined;
  if (args.length === 1) return DEFAULT_LIMIT;
  if (args.length !== 3 || args[1] !== '--limit') return undefined;
  const limit = Number(args[2]);
  return Number.isInteger(limit) && limit > 0 ? limit : undefined;
}

/** `owner/repo` of the current repository. */
async function currentRepo(run: Gh): Promise<string> {
  const viewed = await run(['repo', 'view', '--json', 'nameWithOwner']);
  const parsed: unknown = JSON.parse(ok(viewed, 'gh repo view'));
  if (!isRecord(parsed) || typeof parsed.nameWithOwner !== 'string')
    throw new Error('gh repo view gave no nameWithOwner');
  return parsed.nameWithOwner;
}

/** The pull requests of the `docs/lessons/` files. */
async function fileLessons(root: string): Promise<PendingLesson[]> {
  const files = (await lessonFiles(root)) ?? [];
  const read = await Promise.all(
    files.map(async (file) => ({
      file,
      source: await readFile(join(root, file), 'utf8'),
    })),
  );
  return read.flatMap(({ file, source }) =>
    readLesson(
      root,
      file,
      source,
      new Date().toISOString().slice(0, 10),
    ).pullRequests.map((ref) => ({
      ref,
      text: titleOf(source) ?? file,
      from: file,
      file: true,
    })),
  );
}

/** The rule pull requests of the `Lesson:` lines of the last `limit` merged pull requests. */
async function mergedLessons(
  run: Gh,
  limit: number,
): Promise<{ lessons: PendingLesson[]; scanned: number }> {
  const listed = await run([
    'pr',
    'list',
    '--state',
    'merged',
    '--limit',
    String(limit),
    '--json',
    'number,body',
  ]);
  const parsed: unknown = JSON.parse(ok(listed, 'gh pr list'));
  if (!Array.isArray(parsed)) throw new Error('gh pr list gave no list');
  const lessons = parsed.flatMap((pr: unknown): PendingLesson[] => {
    if (
      !isRecord(pr) ||
      typeof pr.number !== 'number' ||
      typeof pr.body !== 'string'
    )
      return [];
    const from = `#${pr.number}`;
    let section: string | undefined;
    try {
      section = readSection(pr.body, 'handoff');
    } catch {
      return [];
    }
    return lessonsOf(section ?? '').flatMap((lesson) =>
      lesson.form === 'rule'
        ? lesson.refs.map((ref) => ({
            ref,
            text: lesson.text,
            from,
            file: false,
          }))
        : [],
    );
  });
  return { lessons, scanned: parsed.length };
}

/** `owner/repo` and number of a reference; undefined when it names no repository. */
export function resolveRef(
  ref: string,
  current: string,
): { repo: string; number: number } | undefined {
  const url = PULL_URL.exec(ref);
  if (url !== null) return { repo: url[1] ?? '', number: Number(url[2]) };
  const short = SHORT_REF.exec(ref);
  if (short === null) return undefined;
  const [, owner, name, number] = short;
  const [currentOwner] = current.split('/');
  const repo =
    name === undefined ? current : `${owner ?? currentOwner ?? ''}/${name}`;
  return { repo, number: Number(number) };
}

/** `OPEN`, `MERGED`, `CLOSED`, or `MISSING` when it is no pull request `gh` can see. */
async function stateOf(
  run: Gh,
  target: { repo: string; number: number },
): Promise<string> {
  const viewed = await run([
    'pr',
    'view',
    String(target.number),
    '--repo',
    target.repo,
    '--json',
    'state',
  ]);
  if (viewed.code !== 0) {
    if (NOT_FOUND.test(viewed.stderr)) return 'MISSING';
    throw new Error(
      `gh pr view ${target.repo}#${target.number}: ${(viewed.stderr || viewed.stdout).trim()}`,
    );
  }
  const parsed: unknown = JSON.parse(viewed.stdout);
  return isRecord(parsed) && typeof parsed.state === 'string'
    ? parsed.state
    : 'MISSING';
}

function titleOf(source: string): string | undefined {
  return /^# (.+)$/m.exec(source)?.[1]?.trim();
}

function ok(result: ExecResult, what: string): string {
  if (result.code !== 0)
    throw new Error(`${what}: ${(result.stderr || result.stdout).trim()}`);
  return result.stdout;
}

/** Runs `gh` with the arguments. */
export type Gh = (args: readonly string[]) => Promise<ExecResult>;

interface PendingLesson {
  readonly ref: string;
  readonly text: string;
  readonly from: string;
  /** From a `docs/lessons/` file, whose merged pull request should become a path. */
  readonly file: boolean;
}
