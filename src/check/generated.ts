/**
 * The `generated` rule: nothing that is generated is edited by hand.
 * `generated` in `harness.config.ts` lists each generated tree as
 * `{ path, from, command, cwd?, regenerate? }`:
 *
 * - `path` is the repo-relative directory (or single file) the generator
 *   writes; `from` the globs or paths of its sources, the generator itself
 *   included; `command` the argv that regenerates the tree, run in `cwd`
 *   (repo-relative, default the root).
 * - **Header.** Every file under `path` carries `@generated` in its first
 *   lines, followed on that line by the source it names
 *   (`// @generated from crates/api/src by crates/api/tests/generate.rs.`).
 *   A file without it is red.
 * - **Diff.** A change under `path` (an edit, a new or a deleted file) with
 *   no change to a file of `from` since the base is red: the tree was edited
 *   by hand. This needs only the file names of the diff, so it costs
 *   milliseconds.
 * - **Regeneration.** Only where the entry asks for it: `regenerate:
 *   'changed'` runs `command` when a file of `from` or `path` changed,
 *   `'always'` on every run; the default `'never'` does not run it, so
 *   `check` stays fast and offline. The run is red when the command fails
 *   or rewrites a file under `path`; the rewritten files are left in place
 *   to commit. Recommended: `'changed'` wherever CI has the generator's
 *   toolchain. Without a run, any change to a source excuses every change
 *   under the tree, so a source edit followed by a hand edit of the output
 *   passes; the run costs the generator's time, on those pull requests
 *   only.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { changedFiles } from '../affected.ts';
import { baseCommit, exec, passed, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'generated';
/** The header must sit in this many first lines of a file. */
const HEADER_LINES = 5;
/** Bytes read of each file for its header. */
const HEADER_BYTES = 2048;
const GLOB_CHARS = /[*?[{]/;
/** Files a finding names before it says how many more there are. */
const NAMED = 5;
/** Lines of a failed command's output a finding quotes. */
const OUTPUT_LINES = 20;
/** A generator may compile: it gets ten minutes. */
const COMMAND_TIMEOUT_MS = 600_000;

export async function checkGenerated(
  root: string,
  trees: readonly GeneratedTree[],
  env: Record<string, string | undefined>,
): Promise<RuleResult> {
  if (trees.length === 0) return passed(RULE);
  const files = await repoFiles(root);
  const base = await baseCommit(root, env);
  const notices: string[] = [];
  let changed: readonly string[] | undefined;
  if (base === undefined)
    notices.push('no base branch found: the diff check is skipped');
  else {
    const change = await changedFiles(root, base, env);
    changed = [...change.files, ...change.deleted];
  }
  const findings: Finding[] = [];
  for (const tree of trees) {
    const under = files.filter((file) => isUnder(file, tree.path));
    findings.push(...(await headerFindings(root, tree, under)));
    const touched = changed === undefined ? undefined : touches(tree, changed);
    if (touched !== undefined) findings.push(...handEdits(tree, touched));
    if (!shouldRegenerate(tree, touched)) continue;
    const ran = await regenerate(root, tree, env);
    findings.push(...ran.findings);
    notices.push(...ran.notices);
  }
  return { rule: RULE, findings, notices };
}

/** A finding for each file under the tree without its header, and one for an empty tree. */
async function headerFindings(
  root: string,
  tree: GeneratedTree,
  under: readonly string[],
): Promise<Finding[]> {
  if (under.length === 0)
    return [
      {
        message: `${tree.path} holds no file: \`generated\` names a tree that does not exist; run \`${shell(tree.command)}\` or drop the entry`,
      },
    ];
  const heads = await Promise.all(
    under.map(async (file) => ({
      file,
      head: await Bun.file(join(root, file)).slice(0, HEADER_BYTES).text(),
    })),
  );
  return heads.flatMap(({ file, head }) => {
    const problem = headerProblem(head);
    return problem === undefined
      ? []
      : [
          {
            file,
            message: `${problem}: every file under ${tree.path} is generated from ${tree.from.join(', ')} by \`${shell(tree.command)}\`; regenerate it instead of writing it`,
          },
        ];
  });
}

/**
 * What is wrong with a file's header: no `@generated` in its first
 * `HEADER_LINES` lines, or one that names no source. Undefined when it is
 * fine.
 */
export function headerProblem(head: string): string | undefined {
  const lines = head.split('\n').slice(0, HEADER_LINES);
  const line = lines.find((text) => text.includes('@generated'));
  if (line === undefined)
    return `no @generated header in its first ${HEADER_LINES} lines`;
  const rest = line
    .slice(line.indexOf('@generated') + '@generated'.length)
    .replaceAll(/\*\/|-->|"|,/g, '');
  return /\p{L}/u.test(rest)
    ? undefined
    : 'its @generated header names no source: write what it is generated from after @generated';
}

/**
 * The files of the change under the tree's path, and among its sources
 * outside that path: a `from` glob that also covers the tree does not
 * excuse a hand edit.
 */
function touches(tree: GeneratedTree, changed: readonly string[]): Touched {
  return {
    output: changed.filter((file) => isUnder(file, tree.path)),
    sources: changed.filter(
      (file) =>
        !isUnder(file, tree.path) &&
        tree.from.some((pattern) => matches(pattern, file)),
    ),
  };
}

/** One finding when the tree changed and none of its sources did. */
function handEdits(tree: GeneratedTree, touched: Touched): Finding[] {
  if (touched.output.length === 0 || touched.sources.length > 0) return [];
  const [first] = touched.output;
  return [
    {
      ...(first === undefined ? {} : { file: first }),
      message: `${named(touched.output)} changed with no change to ${tree.from.join(', ')}: a generated file is never edited by hand. Edit the source, then regenerate with \`${shell(tree.command)}\``,
    },
  ];
}

function shouldRegenerate(
  tree: GeneratedTree,
  touched: Touched | undefined,
): boolean {
  if (tree.regenerate === 'always') return true;
  if (tree.regenerate === 'never') return false;
  return (
    touched === undefined ||
    touched.output.length > 0 ||
    touched.sources.length > 0
  );
}

/**
 * Runs the generator and compares the tree before and after: red when the
 * command fails or a file under `path` is written, added or removed.
 */
async function regenerate(
  root: string,
  tree: GeneratedTree,
  env: Record<string, string | undefined>,
): Promise<{ findings: Finding[]; notices: string[] }> {
  const before = await fingerprint(root, tree.path);
  const started = performance.now();
  const result = await exec(tree.command, {
    cwd: tree.cwd === undefined ? root : join(root, tree.cwd),
    env,
    timeoutMs: COMMAND_TIMEOUT_MS,
  });
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const notices = [
    `${tree.path}: ran \`${shell(tree.command)}\` (${seconds} s)`,
  ];
  if (result.code !== 0) {
    const output = `${result.stdout}${result.stderr}`
      .trimEnd()
      .split('\n')
      .slice(-OUTPUT_LINES)
      .join('\n');
    return {
      findings: [
        {
          message: `\`${shell(tree.command)}\` failed (exit ${result.code}) regenerating ${tree.path}:\n${output}`,
        },
      ],
      notices,
    };
  }
  const after = await fingerprint(root, tree.path);
  const differ = [...new Set([...before.keys(), ...after.keys()])]
    .filter((file) => before.get(file) !== after.get(file))
    .toSorted();
  if (differ.length === 0) return { findings: [], notices };
  const [first] = differ;
  return {
    findings: [
      {
        ...(first === undefined ? {} : { file: first }),
        message: `\`${shell(tree.command)}\` rewrote ${named(differ)}: the committed tree is not what its sources generate; commit the regenerated files`,
      },
    ],
    notices,
  };
}

/** A hash of every file under the path, by file. */
async function fingerprint(
  root: string,
  path: string,
): Promise<Map<string, string>> {
  const files = (await repoFiles(root)).filter((file) => isUnder(file, path));
  const hashes = await Promise.all(
    files.map(async (file) => {
      const bytes = await readFile(join(root, file));
      return [file, createHash('sha256').update(bytes).digest('hex')] as const;
    }),
  );
  return new Map(hashes);
}

/** A glob matches the file; a plain path matches it and everything below it. */
function matches(pattern: string, file: string): boolean {
  return GLOB_CHARS.test(pattern)
    ? new Bun.Glob(pattern).match(file)
    : isUnder(file, pattern);
}

/** The file is the path, or lies below it. */
function isUnder(file: string, path: string): boolean {
  return file === path || file.startsWith(`${path}/`);
}

function named(files: readonly string[]): string {
  const shown = files.slice(0, NAMED).join(', ');
  const more = files.length - NAMED;
  return more > 0 ? `${shown} and ${more} more` : shown;
}

function shell(command: readonly string[]): string {
  return command.join(' ');
}

/** One entry of `generated` in `harness.config.ts`. */
export interface GeneratedTree {
  /** The directory (or file) the generator writes, repo-relative. */
  readonly path: string;
  /** Globs or paths of the sources, the generator included. */
  readonly from: readonly string[];
  /** The argv that regenerates the tree. */
  readonly command: readonly string[];
  /** Where `command` runs, repo-relative; undefined: the root. */
  readonly cwd?: string;
  /** When `check` runs `command`: never (default), when the tree or its sources changed, or always. */
  readonly regenerate: Regenerate;
}

export type Regenerate = 'never' | 'changed' | 'always';

interface Touched {
  readonly output: readonly string[];
  readonly sources: readonly string[];
}
