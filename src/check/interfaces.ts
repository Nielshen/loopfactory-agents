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
 * - A move to a new version line may remove and change, but only in the
 *   open: the `Interface:` line must say "breaking" and name the new
 *   version, and the notice lists what broke. A move back to a lower
 *   version, and adding a version to a snapshot that had none or dropping
 *   one, are red.
 * - A missing or unreadable snapshot is red.
 *
 * Pure code: git and the files, and the body only when a snapshot changed
 * (from `LOOPFACTORY_PR_BODY_FILE`, the CI event or `gh`).
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { interfaceLinesOf, interfaceProblems } from '../handoff/body-check.ts';
import { parseSnapshot, versionLine } from './interface-surface.ts';
import type { InterfaceKind, Surface } from './interface-surface.ts';
import { prBody } from './pr-body.ts';
import { baseCommit, exec, passed } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'interfaces';
/** Entries a finding names before it says how many more there are. */
const NAMED = 8;
const KEEP =
  'Keep them; a breaking change moves to a new version, with an Interface: line that says "breaking" and names it';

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
  return { changed: true, ...judge(entry, old.surface, after.surface) };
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
  const moved = versionMoveProblem(before.version, after.version);
  const findings = moved === undefined ? [] : [{ file, message: moved }];
  const broken = [...removed, ...changed];
  if (broken.length === 0 || after.version === undefined)
    return { notices, findings };
  notices.push(`${file}: breaking in ${after.version}: ${named(broken)}`);
  return {
    notices,
    findings,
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
): string | undefined {
  if (before === undefined)
    return `adds the version ${shown(after)} to a snapshot that had none: a version cannot open a way around the removal check; keep the snapshot unversioned or add the version without changing an entry`;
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
 * A finding unless an `Interface:` line says "breaking" and names the new
 * version (as written, or as `v<line>`).
 */
function breakingProblem(lines: readonly string[], move: Breaking): Finding[] {
  const names = [move.version.trim(), `v${versionLine(move.version) ?? ''}`];
  const said = lines.some(
    (line) =>
      /\bbreaking\b/i.test(line) &&
      names.some((name) =>
        new RegExp(`(?<![\\w.])${escapeRegExp(name)}(?!\\w|\\.\\w)`, 'i').test(
          line,
        ),
      ),
  );
  if (said) return [];
  return [
    {
      file: move.file,
      message: `moves to version ${move.version} and removes or changes ${named(move.keys)}: say so on the Interface: line with the word "breaking" and the version ${move.version}`,
    },
  ];
}

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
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
