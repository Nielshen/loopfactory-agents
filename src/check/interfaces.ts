/**
 * The `interfaces` rule, modelled on `frozen`: an interface does not change
 * by accident. `interfaces` in `harness.config.ts` lists snapshot files,
 * each `{ snapshot, kind }` with a kind of `INTERFACE_KINDS`; what each
 * kind's entries and version are is in `./interface-surface.ts`.
 *
 * - A snapshot that differs from the base is listed as "interface
 *   changed", with the entries it adds, and the pull request body needs an
 *   `Interface:` line saying what changed (`interfaceProblems`).
 * - Within one version line (the same major; `0.x` counts its minor), a
 *   removed entry or a changed type is red; an added entry passes.
 * - A move to a new version line may remove and change, but only when
 *   declared in a closed form, `Interface: breaking <new version>: <what
 *   broke, in three words or more>`; the notice lists what broke. A move
 *   back to a lower version and dropping a version are red. A version may
 *   be added to a snapshot that had none, in a change that removes and
 *   changes nothing.
 * - A missing or unreadable snapshot is red.
 *
 * Pure code: git and the files, and the body only when a snapshot changed
 * (from `LOOPFACTORY_PR_BODY_FILE`, the CI event or `gh`).
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  interfaceLinesOf,
  interfaceProblems,
  isReason,
} from '../handoff/body-check.ts';
import { parseSnapshot, versionLine } from './interface-surface.ts';
import type { InterfaceKind, Surface } from './interface-surface.ts';
import { prBody } from './pr-body.ts';
import { baseCommit, exec, passed } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'interfaces';
/** Entries a finding names before it says how many more there are. */
const NAMED = 8;
/** The declaration of a break: `breaking <version>: <what broke>`. */
const BREAKING = /^breaking[ \t]+([^\s:]+)[ \t]*:[ \t]*(.*)$/i;
const KEEP =
  'Keep them; a breaking change moves to a new version and declares it with "Interface: breaking <version>: <what broke>"';

export async function checkInterfaces(
  root: string,
  snapshots: readonly InterfaceSnapshot[],
  env: Record<string, string | undefined>,
): Promise<RuleResult> {
  if (snapshots.length === 0) return passed(RULE);
  const base = await baseCommit(root, env);
  const notices: string[] =
    base === undefined
      ? ['no base branch found: snapshots not compared, only read']
      : [];
  const findings: Finding[] = [];
  const changed: string[] = [];
  const breaking: Breaking[] = [];
  for (const entry of snapshots) {
    const result = await compareSnapshot(root, entry, base);
    findings.push(...result.findings);
    notices.push(...result.notices);
    if (result.changed) changed.push(entry.snapshot);
    if (result.breaking !== undefined) breaking.push(result.breaking);
  }
  if (changed.length === 0) return { rule: RULE, findings, notices };
  const body = await prBody(root, env);
  if (body === undefined) {
    notices.push('no pull request body: the Interface: line is not checked');
    return { rule: RULE, findings, notices };
  }
  const lines = interfaceLinesOf(body.body);
  findings.push(
    ...interfaceProblems(body.body, changed).map((message) => ({ message })),
    ...breaking.flatMap((move) => breakingProblem(lines, move)),
  );
  return { rule: RULE, findings, notices };
}

/** One snapshot against its base: whether it changed, and what broke. */
async function compareSnapshot(
  root: string,
  entry: InterfaceSnapshot,
  base: string | undefined,
): Promise<Compared> {
  const { snapshot: file, kind } = entry;
  let text: string;
  try {
    text = await readFile(join(root, file), 'utf8');
  } catch {
    return {
      changed: false,
      notices: [],
      findings: [
        {
          file,
          message: `the ${kind} snapshot ${file} is missing: regenerate it, or drop its \`interfaces\` entry`,
        },
      ],
    };
  }
  const after = parsed(file, kind, text);
  if ('finding' in after)
    return { changed: false, notices: [], findings: [after.finding] };
  const unread = after.surface.unread ?? [];
  const compared = await againstBase(root, entry, base, {
    text,
    surface: after.surface,
  });
  return unread.length === 0
    ? compared
    : {
        ...compared,
        notices: [
          `${file}: not read, so not compared: ${unread.join('; ')}`,
          ...compared.notices,
        ],
      };
}

/** The snapshot as it is now against its text at the base. */
async function againstBase(
  root: string,
  entry: InterfaceSnapshot,
  base: string | undefined,
  now: { text: string; surface: Surface },
): Promise<Compared> {
  const { snapshot: file, kind } = entry;
  const { text } = now;
  if (base === undefined) return { changed: false, notices: [], findings: [] };
  const before = await atBase(root, base, file);
  if (before === text) return { changed: false, notices: [], findings: [] };
  const notices = [`interface changed: ${file} (${kind})`];
  if (before === undefined) return { changed: true, notices, findings: [] };
  const old = parsed(file, kind, before);
  if ('finding' in old) {
    notices.push(`${file} could not be read at the base: not compared`);
    return { changed: true, notices, findings: [] };
  }
  return { changed: true, ...judge(entry, old.surface, now.surface) };
}

/** What moved between two surfaces of a changed snapshot. */
function judge(
  { snapshot: file, kind }: InterfaceSnapshot,
  before: Surface,
  after: Surface,
): Omit<Compared, 'changed'> {
  const { removed, changed, added } = difference(before, after);
  const notices = [
    `interface changed: ${file} (${kind})`,
    ...(added.length === 0 ? [] : [`${file}: adds ${named(added)}`]),
  ];
  const from = versionLine(before.version);
  const to = versionLine(after.version);
  if (from === to)
    return {
      notices,
      findings: sameVersion(file, after.version, removed, changed),
    };
  notices.push(
    `${file}: version ${shown(before.version)} → ${shown(after.version)}`,
  );
  const broken = [...removed, ...changed];
  if (broken.length > 0)
    notices.push(
      `${file}: breaking in ${shown(after.version)}: ${named(broken)}`,
    );
  const moved = versionMoveProblem(
    before.version,
    after.version,
    broken.length > 0,
  );
  if (moved !== undefined)
    return { notices, findings: [{ file, message: moved }] };
  if (broken.length === 0 || after.version === undefined)
    return { notices, findings: [] };
  return {
    notices,
    findings: [],
    breaking: { file, version: after.version, keys: broken },
  };
}

/** The file at the base; undefined when it did not exist there. */
async function atBase(
  root: string,
  base: string,
  file: string,
): Promise<string | undefined> {
  const shown = await exec(['git', 'show', `${base}:${file}`], { cwd: root });
  return shown.code === 0 ? shown.stdout : undefined;
}

function parsed(
  file: string,
  kind: InterfaceKind,
  text: string,
): { surface: Surface } | { finding: Finding } {
  try {
    return { surface: parseSnapshot(kind, text) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      finding: {
        file,
        message: `${file} is not a ${kind} snapshot: ${reason}`,
      },
    };
  }
}

/** The keys removed, the types changed and the keys added. */
function difference(
  before: Surface,
  after: Surface,
): { removed: string[]; changed: string[]; added: string[] } {
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [key, type] of before.entries) {
    const now = after.entries.get(key);
    if (now === undefined) removed.push(key);
    else if (now !== type) changed.push(`${key}: ${type} → ${now}`);
  }
  const added = [...after.entries.keys()].filter(
    (key) => !before.entries.has(key),
  );
  return { removed, changed, added };
}

function sameVersion(
  file: string,
  version: string | undefined,
  removed: readonly string[],
  changed: readonly string[],
): Finding[] {
  const within = `within version ${shown(version)}`;
  return [
    ...(removed.length === 0
      ? []
      : [{ file, message: `removed ${within}: ${named(removed)}. ${KEEP}` }]),
    ...(changed.length === 0
      ? []
      : [
          {
            file,
            message: `type changed ${within}: ${named(changed)}. Add a new entry instead. ${KEEP}`,
          },
        ]),
  ];
}

/** Why a version move is refused: a version added or dropped, or a lower one. */
function versionMoveProblem(
  before: string | undefined,
  after: string | undefined,
  breaks: boolean,
): string | undefined {
  if (before === undefined)
    return breaks
      ? `adds the version ${shown(after)} to a snapshot that had none and removes or changes entries in the same change: add the version first, in a pull request that removes and changes nothing`
      : undefined;
  if (after === undefined)
    return `drops its version ${before}: a snapshot keeps its version`;
  const from = numbers(versionLine(before));
  const to = numbers(versionLine(after));
  if (from === undefined || to === undefined) return undefined;
  const lower =
    from[0] === to[0]
      ? (to[1] ?? 0) < (from[1] ?? 0)
      : (to[0] ?? 0) < (from[0] ?? 0);
  return lower
    ? `moves back from version ${before} to ${after}: a version only goes up`
    : undefined;
}

/** `1` → `[1]`, `0.3` → `[0, 3]`; undefined for a version that is not a number. */
function numbers(line: string | undefined): number[] | undefined {
  if (line === undefined || !/^\d+(?:\.\d+)?$/.test(line)) return undefined;
  return line.split('.').map(Number);
}

/**
 * A finding unless an `Interface:` line declares the break in the one form
 * that authorises it: `breaking <version>: <what broke>`, at the start of
 * the value, with the snapshot's new version (`normalVersion`) and a reason
 * of at least three words. Any other wording is a plain `Interface:` line.
 */
function breakingProblem(lines: readonly string[], move: Breaking): Finding[] {
  const declared = lines.some((line) => {
    const match = BREAKING.exec(line);
    return (
      match !== null &&
      normalVersion(match[1] ?? '') === normalVersion(move.version) &&
      isReason(match[2] ?? '')
    );
  });
  if (declared) return [];
  return [
    {
      file: move.file,
      message: `moves to version ${move.version} and removes or changes ${named(move.keys)}: declare it on a line of its own, "Interface: breaking ${move.version}: <what broke and who must follow>"`,
    },
  ];
}

/** `v01.2.0` → `1.2.0`: no `v`, no leading zeros; a pre-release kept as written. */
function normalVersion(version: string): string {
  const text = version.trim().replace(/^v/i, '');
  const dash = text.indexOf('-');
  const core = dash === -1 ? text : text.slice(0, dash);
  const rest = dash === -1 ? '' : text.slice(dash);
  const parts = core
    .split('.')
    .map((part) => (/^\d+$/.test(part) ? String(Number(part)) : part));
  return `${parts.join('.')}${rest}`;
}

function shown(version: string | undefined): string {
  return version ?? '(none)';
}

function named(items: readonly string[]): string {
  const shown = items.slice(0, NAMED).join('; ');
  const more = items.length - NAMED;
  return more > 0 ? `${shown} and ${more} more` : shown;
}

/** One entry of `interfaces` in `harness.config.ts`. */
export interface InterfaceSnapshot {
  /** The snapshot file, repo-relative. */
  readonly snapshot: string;
  readonly kind: InterfaceKind;
}

interface Compared {
  readonly changed: boolean;
  readonly findings: Finding[];
  readonly notices: string[];
  /** Entries removed or changed by a move to a new version. */
  readonly breaking?: Breaking;
}

/** A move to a new version that removes or changes entries. */
interface Breaking {
  readonly file: string;
  readonly version: string;
  readonly keys: readonly string[];
}
