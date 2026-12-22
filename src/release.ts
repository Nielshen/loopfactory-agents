/**
 * `loopfactory release` (docs/plan/build/step-14-domain-skills.md,
 * docs/plan/open-source.md section 13): prepare a release locally, and the
 * gates and assets of `.github/workflows/release.yml`.
 *
 *   loopfactory release prepare <version>          bump the version, run check and the stale cases
 *   loopfactory release verify <tag>               the tag's version and full-suite record
 *   loopfactory release signature <tag> [--repo <owner/name>]  GitHub verified the tag's signature
 *   loopfactory release checksum <ref> --out <file>   the plugin tree's SHA-256 list
 *   loopfactory release notes <tag> --tree-file <file> [--repo <owner/name>]
 *   loopfactory release reanchor <old-clone> [--write]  move records onto a fresh history
 *
 * `prepare` changes the version of `.claude-plugin/plugin.json` and
 * `package.json` and nothing else, runs `check`, then `loopfactory eval
 * green` on the gating cases without a valid record (live runs on the
 * owner's login, 3 runs each, on the pinned model; none when every record
 * is valid, all of them the first time), checks the
 * records like the workflow will, and prints the commands that are the
 * owner's alone: the commit, and the signed tag. It never creates, signs or
 * pushes a tag. It starts only from a clean tree (the release files may
 * already be changed by an earlier attempt), so the records it writes
 * belong to a commit.
 *
 * `--repo` defaults to `GITHUB_REPOSITORY`.
 *
 * Exit codes: 0 done; 1 refused or a gate failed; 2 usage error.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Io } from './check.ts';
import { exec, withoutToken } from './check/shared.ts';
import { DEFAULT_MODEL } from './eval/config.ts';
import { readHistory } from './eval/records.ts';
import { releaseNotes } from './release/notes.ts';
import { reanchorPlan, writeReanchor } from './release/reanchor.ts';
import { signatureFindings } from './release/signature.ts';
import type { GhApi } from './release/signature.ts';
import {
  RELEASE_FILES,
  caseFindings,
  gateSplit,
  suiteFindings,
} from './release/suite.ts';
import { sha256, treeList } from './release/tree.ts';
import {
  VERSIONED_FILES,
  bumpManifest,
  parseVersion,
  readManifest,
  tagOf,
  versionOfTag,
} from './release/version.ts';

const USAGE = [
  'usage: loopfactory release prepare <version>',
  '       loopfactory release verify <tag>',
  '       loopfactory release signature <tag> [--repo <owner/name>]',
  '       loopfactory release checksum <ref> --out <file>',
  '       loopfactory release notes <tag> --tree-file <file> [--repo <owner/name>]',
  '       loopfactory release reanchor <old-clone> [--write]',
].join('\n');
const BIN = fileURLToPath(new URL('../bin/loopfactory', import.meta.url));
const REPO = /^[\w.-]+\/[\w.-]+$/;

export async function release(
  args: readonly string[],
  io: Io,
  root = process.cwd(),
  env: Record<string, string | undefined> = process.env,
  deps: ReleaseDeps = defaultDeps(root),
): Promise<number> {
  const options = parseReleaseArgs(args, env);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  try {
    if (options.mode === 'prepare')
      return await prepare(root, options.version, io, deps);
    if (options.mode === 'verify')
      return report(io, 'verify', await verifyFindings(root, options.tag));
    if (options.mode === 'signature')
      return report(
        io,
        'signature',
        await signatureFindings(
          deps.api,
          options.repo,
          options.tag,
          await revParse(root, 'HEAD'),
        ),
      );
    if (options.mode === 'reanchor')
      return await reanchor(root, options.from, options.write, io);
    if (options.mode === 'checksum') {
      const list = await treeList(root, options.ref);
      await mkdir(dirname(options.out), { recursive: true });
      await writeFile(options.out, list);
      io.log(`${sha256(list)}  ${options.out}`);
      return 0;
    }
    io.log(
      await releaseNotes({
        root,
        tag: options.tag,
        repo: options.repo,
        treeList: await Bun.file(options.treeFile).text(),
      }),
    );
    return 0;
  } catch (error) {
    io.error(
      `release: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

export function parseReleaseArgs(
  args: readonly string[],
  env: Record<string, string | undefined> = {},
): ReleaseOptions | undefined {
  const [mode, target, ...rest] = args;
  if (target === undefined || target.startsWith('-')) return undefined;
  if (mode === 'reanchor')
    return rest.length === 0 || (rest.length === 1 && rest[0] === '--write')
      ? { mode, from: target, write: rest.length === 1 }
      : undefined;
  const flags = parseFlags(rest);
  if (flags === undefined) return undefined;
  const repo = flags.get('--repo') ?? env.GITHUB_REPOSITORY;
  const validRepo = repo !== undefined && REPO.test(repo) ? repo : undefined;
  const tagVersion = versionOfTag(target);
  const only = (...allowed: string[]): boolean =>
    [...flags.keys()].every((flag) => allowed.includes(flag));
  if (mode === 'prepare') {
    const version = parseVersion(target);
    return version !== undefined && only() ? { mode, version } : undefined;
  }
  if (mode === 'verify')
    return tagVersion !== undefined && only()
      ? { mode, tag: target }
      : undefined;
  if (mode === 'signature')
    return tagVersion !== undefined && validRepo !== undefined && only('--repo')
      ? { mode, tag: target, repo: validRepo }
      : undefined;
  if (mode === 'checksum') {
    const out = flags.get('--out');
    return out !== undefined && only('--out')
      ? { mode, ref: target, out }
      : undefined;
  }
  if (mode === 'notes') {
    const treeFile = flags.get('--tree-file');
    return tagVersion !== undefined &&
      validRepo !== undefined &&
      treeFile !== undefined &&
      only('--tree-file', '--repo')
      ? { mode, tag: target, repo: validRepo, treeFile }
      : undefined;
  }
  return undefined;
}

/** What keeps the checked-out tag from being released; empty when nothing does. */
export async function verifyFindings(
  root: string,
  tag: string,
): Promise<string[]> {
  const findings: string[] = [];
  const version = versionOfTag(tag);
  const tagCommit = await exec(
    ['git', 'rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`],
    { cwd: root },
  );
  const head = await revParse(root, 'HEAD');
  if (tagCommit.code !== 0) findings.push(`no tag ${tag} in this clone`);
  else if (tagCommit.stdout.trim() !== head)
    findings.push(`the checkout ${head} is not the commit of ${tag}`);
  for (const path of VERSIONED_FILES) {
    const manifest = await readManifest(root, path);
    if (manifest.version !== version)
      findings.push(
        `${path} says version ${String(manifest.version)}, the tag ${tag}`,
      );
  }
  const changed = await statusLines(root);
  if (changed.length > 0)
    findings.push(
      `the working tree has changes: ${changed.map((line) => line.trim()).join(', ')}`,
    );
  findings.push(...(await suiteFindings(root, await readHistory(root))));
  return findings;
}

async function prepare(
  root: string,
  version: string,
  io: Io,
  deps: ReleaseDeps,
): Promise<number> {
  const tag = tagOf(version);
  const changed = (await statusLines(root)).filter(
    (line) => !RELEASE_FILES.includes(line.slice(3)),
  );
  if (changed.length > 0) {
    io.error(
      `release prepare: commit or drop these first, the suite record must belong to a commit: ${changed.join(', ')}`,
    );
    return 1;
  }
  const existing = await exec(
    ['git', 'rev-parse', '--verify', '--quiet', `refs/tags/${tag}`],
    { cwd: root },
  );
  if (existing.code === 0) {
    io.error(`release prepare: the tag ${tag} exists already`);
    return 1;
  }
  for (const path of VERSIONED_FILES) {
    const text = await Bun.file(join(root, path)).text();
    const bumped = bumpManifest(text, version, path);
    if (bumped !== text) await writeFile(join(root, path), bumped);
    io.log(`release prepare: ${path} version ${version}`);
  }
  if ((await deps.runCheck()) !== 0) {
    io.error('release prepare: check is red; fix it and run prepare again');
    return 1;
  }
  // Only the gating cases without a valid record run: a record stays valid
  // while its case's inputs are unchanged (src/release/suite.ts). The records
  // decide, not `eval`'s exit code.
  const stale = [...(await caseFindings(root, await readHistory(root))).keys()];
  if (stale.length === 0)
    io.log(
      'release prepare: every gating case has a valid green record; no eval run needed',
    );
  else {
    io.log(
      `release prepare: running ${stale.length} case(s) on ${DEFAULT_MODEL} whose inputs changed (loopfactory eval green): ${stale.join(', ')}`,
    );
    await deps.runSuite(stale);
  }
  const { recordedOnly } = await gateSplit(root);
  if (recordedOnly.length > 0)
    io.log(
      `release prepare: recorded, not gating (targets in skills/in-progress): ${recordedOnly.join(', ')}`,
    );
  const findings = await suiteFindings(root, await readHistory(root));
  if (findings.length > 0) {
    for (const finding of findings) io.error(`  ${finding}`);
    io.error(
      'release prepare: the suite is not green for this tree; fix it and run prepare again',
    );
    return 1;
  }
  const { name } = await readManifest(root);
  for (const line of nextSteps(
    typeof name === 'string' ? name : 'release',
    tag,
  ))
    io.log(line);
  return 0;
}

/** Prints the plan of `release reanchor` and, with `write`, applies it to the history file. */
async function reanchor(
  root: string,
  from: string,
  write: boolean,
  io: Io,
): Promise<number> {
  const { head, steps } = await reanchorPlan(root, from);
  for (const step of steps)
    io.log(
      step.from === undefined
        ? `release reanchor: ${step.case}: kept, ${step.reason}`
        : `release reanchor: ${step.case}: line ${String(step.line)} ${step.from.slice(0, 12)} -> ${head.slice(0, 12)}, ${step.reason}`,
    );
  const planned = steps.filter((step) => step.from !== undefined).length;
  if (!write) {
    io.log(
      `release reanchor: ${planned} record(s) would move; run with --write to apply`,
    );
    return 0;
  }
  io.log(
    `release reanchor: moved ${await writeReanchor(root, head, steps)} record(s) to ${head}`,
  );
  return 0;
}

/** The owner's steps after a green prepare; the tag command is printed, never run. */
export function nextSteps(name: string, tag: string): string[] {
  return [
    `release prepare: ${tag} is ready; check and every gating case are green.`,
    'Next, by the owner:',
    `  1. Commit the release files on this branch, open the PR and merge it:`,
    `       git add ${RELEASE_FILES.join(' ')}`,
    `       git commit -m "chore(release): ${tag}"`,
    '  2. Sign the tag on the merged commit of main and push it:',
    '       git fetch origin',
    `       git tag -s ${tag} -m "${name} ${tag}" origin/main`,
    `       git push origin ${tag}`,
    '     The release workflow then checks the signature, the version and the suite record,',
    '     publishes the tree checksum (and its attestation once the repo is public) and',
    '     publishes the package to GitHub Packages (docs/guides/install.md).',
  ];
}

function report(io: Io, step: string, findings: readonly string[]): number {
  if (findings.length === 0) {
    io.log(`release ${step}: ok`);
    return 0;
  }
  for (const finding of findings) io.error(`release ${step}: ${finding}`);
  return 1;
}

async function revParse(root: string, ref: string): Promise<string> {
  const parsed = await exec(['git', 'rev-parse', '--verify', ref], {
    cwd: root,
  });
  if (parsed.code !== 0)
    throw new Error(`git rev-parse ${ref} failed: ${parsed.stderr.trim()}`);
  return parsed.stdout.trim();
}

/** `git status --porcelain` lines, untracked files included. */
async function statusLines(root: string): Promise<string[]> {
  const status = await exec(['git', 'status', '--porcelain'], { cwd: root });
  if (status.code !== 0)
    throw new Error(`git status failed: ${status.stderr.trim()}`);
  return status.stdout.split('\n').filter((line) => line.trim() !== '');
}

function parseFlags(args: readonly string[]): Map<string, string> | undefined {
  const flags = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index] ?? '';
    const value = args[index + 1];
    if (!flag.startsWith('--') || value === undefined || value === '')
      return undefined;
    flags.set(flag, value);
  }
  return flags;
}

function defaultDeps(root: string): ReleaseDeps {
  const run = async (args: readonly string[]): Promise<number> => {
    const child = Bun.spawn([process.execPath, '--no-env-file', BIN, ...args], {
      cwd: root,
      env: withoutToken(process.env),
      stdio: ['inherit', 'inherit', 'inherit'],
    });
    return child.exited;
  };
  return {
    runCheck: async () => run(['check']),
    runSuite: async (cases) => run(['eval', 'green', ...cases]),
    api: async (path) => {
      const fetched = await exec(['gh', 'api', path], { cwd: root });
      if (fetched.code !== 0)
        throw new Error(`gh api ${path} failed: ${fetched.stderr.trim()}`);
      return JSON.parse(fetched.stdout) as unknown;
    },
  };
}

/** The side effects `release` needs, replaced in tests. */
export interface ReleaseDeps {
  /** `loopfactory check`; its exit code. */
  readonly runCheck: () => Promise<number>;
  /** `loopfactory eval green <case…>`; its exit code. */
  readonly runSuite: (cases: readonly string[]) => Promise<number>;
  readonly api: GhApi;
}

export type ReleaseOptions =
  | { readonly mode: 'prepare'; readonly version: string }
  | { readonly mode: 'verify'; readonly tag: string }
  | { readonly mode: 'signature'; readonly tag: string; readonly repo: string }
  | { readonly mode: 'checksum'; readonly ref: string; readonly out: string }
  | {
      readonly mode: 'reanchor';
      readonly from: string;
      readonly write: boolean;
    }
  | {
      readonly mode: 'notes';
      readonly tag: string;
      readonly repo: string;
      readonly treeFile: string;
    };
