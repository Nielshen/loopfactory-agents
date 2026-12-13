/**
 * Fixed-tests rule (docs/plan/tdd-loop.md, section 7, step 4): tests stay fixed.
 *
 * Red records (`docs/specs/<slug>.red.jsonl`) only grow: a commit that edits
 * or removes a line, a merge that drops one, and any commit with the trailer
 * `Loopfactory-Role: implementer` that touches a red file are findings.
 *
 * The task's bound files are the test files of the red records this branch
 * added, with the snapshot and support files each record binds
 * (`src/red/support.ts`). Per task and file, the FIRST record binds the file
 * as red first ran it (its git blob id); the newest record gives the verdict,
 * which must be red. Then, fail-closed:
 *
 * - a commit must hold the bound version, and that commit is not an
 *   implementer's;
 * - every later commit that changes a bound file must carry
 *   `Loopfactory-Role: test-implementer`: a test that looks wrong goes back to
 *   its author with the reason;
 * - HEAD must hold the file as the last commit that changed it left it, so a
 *   change made while resolving a merge is a finding too.
 *
 * Changes not yet committed, and a changed `bunfig.toml` or `tsconfig*.json`
 * (preload, test root, `exclude`), are notices. Pure code: git and the record
 * files, never a test run.
 */
import { RED_SUFFIX, SPECS_DIR, parseRedRecords } from '../red/record.ts';
import type { BoundFile, RedFileRecord, RedRecord } from '../red/record.ts';
import { baseCommit, exec, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'fixed-tests';
const ROLE_TRAILER = 'Loopfactory-Role';
const TEST_AUTHOR = 'test-implementer';
const IMPLEMENTER = 'implementer';
const RECORD_START = '\u001E';
const FIELD = '\u001F';
const RUN_CONFIG = /(?:^|\/)(?:bunfig\.toml|tsconfig[^/]*\.json)$/;

export async function checkFixedTests(
  root: string,
  env: Record<string, string | undefined>,
): Promise<RuleResult> {
  const base = await baseCommit(root, env);
  if (base === undefined)
    return {
      rule: RULE,
      findings: [],
      notices: ['no base branch found: red records not compared, skipped'],
    };
  const git = gitReader(root);
  const commits = await branchCommits(root, base);
  const findings: Finding[] = [];
  const notices: string[] = [];
  const groups = new Map<string, Group>();
  for (const path of await redFiles(root, base, commits)) {
    findings.push(...(await appendOnly(git, base, path, commits)));
    const added = await addedRecords(git, base, path).catch(
      (error: unknown) => {
        findings.push({
          file: path,
          message: error instanceof Error ? error.message : String(error),
        });
        return [];
      },
    );
    const slug = path.slice(SPECS_DIR.length + 1, -RED_SUFFIX.length);
    for (const record of added) addToGroup(groups, slug, record);
  }
  if (groups.size === 0) return { rule: RULE, findings, notices };
  for (const entry of [...groups.values()].toSorted((a, b) =>
    a.label.localeCompare(b.label),
  )) {
    if (entry.newest.verdict !== 'red')
      findings.push({
        file: entry.test,
        message: `${entry.label}: its newest red run was rejected (${entry.newest.reason ?? 'rejected'}): run \`loopfactory red\` again once the test fails on an assertion`,
      });
    for (const bound of entry.bound) {
      const problem = await boundProblem(git, base, commits, entry, bound);
      findings.push(...problem.findings);
      notices.push(...problem.notices);
    }
  }
  notices.push(...(await runConfigNotices(root, base)));
  return { rule: RULE, findings, notices };
}

/**
 * Every commit that touched the red file only appended to it, no implementer
 * commit touched it, and HEAD and the work tree still hold every line the
 * base and the branch added, in order.
 */
async function appendOnly(
  git: GitReader,
  base: string,
  path: string,
  commits: readonly Commit[],
): Promise<Finding[]> {
  const findings: Finding[] = [];
  const added = new Set<string>();
  for (const commit of commits.filter((entry) => entry.files.includes(path))) {
    const short = commit.sha.slice(0, 7);
    if (commit.roles.includes(IMPLEMENTER))
      findings.push({
        file: path,
        message: `implementer commit ${short} changed ${path}: red records are written by red for the test author, never by the implementer`,
      });
    const before = lines(await git.text(`${commit.sha}^`, path));
    const after = lines(await git.text(commit.sha, path));
    if (!startsWith(after, before))
      findings.push({
        file: path,
        message: `commit ${short} edited or removed red records in ${path}: red records only grow`,
      });
    for (const line of after) if (!before.includes(line)) added.add(line);
  }
  const head = lines(await git.text('HEAD', path));
  if (!startsWith(head, lines(await git.text(base, path))))
    findings.push({
      file: path,
      message: `${path} lost or changed records of the base branch: red records only grow`,
    });
  else if ([...added].some((line) => !head.includes(line)))
    findings.push({
      file: path,
      message: `${path} lost records a branch commit added (in a merge): red records only grow`,
    });
  if (!startsWith(lines(await git.worktreeText(path)), head))
    findings.push({
      file: path,
      message: `${path} has edited or removed records in the work tree: red records only grow`,
    });
  return findings;
}

/** The records of a red file in the work tree that are not in its version at the base. */
async function addedRecords(
  git: GitReader,
  base: string,
  path: string,
): Promise<RedRecord[]> {
  const now = parseRedRecords(path, (await git.worktreeText(path)) ?? '');
  const old = new Set(
    parseRedRecords(path, (await git.text(base, path)) ?? '').map((record) =>
      JSON.stringify(record),
    ),
  );
  return now.filter((record) => !old.has(JSON.stringify(record)));
}

/** Adds one record to its task-and-file groups: the first binds, the newest decides. */
function addToGroup(
  groups: Map<string, Group>,
  slug: string,
  record: RedRecord,
): void {
  for (const file of record.files) {
    const key = `${slug} ${record.task} ${file.path}`;
    const known = groups.get(key);
    const files: BoundFile[] = [
      { path: file.path, blob: file.blob },
      ...file.support,
    ];
    if (known === undefined) {
      groups.set(key, {
        label: `${slug} ${record.task}: ${file.path}`,
        test: file.path,
        bound: files,
        newest: file,
      });
      continue;
    }
    const paths = new Set(known.bound.map((bound) => bound.path));
    groups.set(key, {
      ...known,
      bound: [
        ...known.bound,
        ...files.filter((bound) => !paths.has(bound.path)),
      ],
      newest: file,
    });
  }
}

async function boundProblem(
  git: GitReader,
  base: string,
  commits: readonly Commit[],
  entry: Group,
  bound: BoundFile,
): Promise<Problem> {
  const { path, blob } = bound;
  const label =
    path === entry.test ? entry.label : `${entry.label} (bound ${path})`;
  const touching = commits.filter((commit) => commit.files.includes(path));
  const redAt = await redPoint(git, base, touching, bound);
  const worktree = (await git.worktreeBlob(path)) ?? '';
  if (redAt === undefined)
    return worktree === blob
      ? {
          findings: [],
          notices: [`${label}: the version red ran on is not committed yet`],
        }
      : {
          findings: [
            {
              file: path,
              message: `${label}: no commit holds the file as red first ran it: commit the tests red ran on, or run red again before any implementation`,
            },
          ],
          notices: [],
        };
  const findings: Finding[] = [];
  const first = touching[redAt];
  if (first?.roles.includes(IMPLEMENTER) === true)
    findings.push({
      file: path,
      message: `${label}: the version red ran on first appears in implementer commit ${first.sha.slice(0, 7)}`,
    });
  for (const commit of touching.slice(redAt + 1))
    if (!commit.roles.includes(TEST_AUTHOR))
      findings.push({
        file: path,
        message: `${label}: commit ${commit.sha.slice(0, 7)} changed it after its red run without \`${ROLE_TRAILER}: ${TEST_AUTHOR}\`; tests stay fixed, a test that looks wrong goes back to its author with the reason (docs/plan/tdd-loop.md, section 7)`,
      });
  const last = touching.at(-1);
  const expected = (await git.blob(last?.sha ?? base, path)) ?? '';
  const head = (await git.blob('HEAD', path)) ?? '';
  if (head !== expected)
    findings.push({
      file: path,
      message: `${label}: HEAD differs from the last commit that changed it: it was changed in a merge commit`,
    });
  return {
    findings,
    notices:
      worktree === head
        ? []
        : [`${label}: changed after its red run and not committed yet`],
  };
}

/**
 * Where the bound version first exists: `-1` at the base, the index of the
 * first touching commit that holds it, `undefined` when none does.
 */
async function redPoint(
  git: GitReader,
  base: string,
  touching: readonly Commit[],
  bound: BoundFile,
): Promise<number | undefined> {
  if (((await git.blob(base, bound.path)) ?? '') === bound.blob) return -1;
  for (const [index, commit] of touching.entries())
    if (((await git.blob(commit.sha, bound.path)) ?? '') === bound.blob)
      return index;
  return undefined;
}

/** A notice per test-run config the branch changes; it can change how bound tests run. */
async function runConfigNotices(root: string, base: string): Promise<string[]> {
  const diff = await exec(
    ['git', 'diff', '--name-only', '--no-renames', base, '--'],
    { cwd: root },
  );
  return diff.stdout
    .split('\n')
    .filter((path) => RUN_CONFIG.test(path))
    .map(
      (path) =>
        `${path} changed on this branch: it can change how the bound tests run (preload, test root, exclude)`,
    );
}

/** Non-merge commits after the base, oldest first, with their roles and changed paths. */
async function branchCommits(root: string, base: string): Promise<Commit[]> {
  const result = await exec(
    [
      'git',
      'log',
      '--reverse',
      '--topo-order',
      '--no-merges',
      '--no-renames',
      '--name-only',
      `--format=${RECORD_START}%H${FIELD}%(trailers:key=${ROLE_TRAILER},valueonly,separator=%x2C)`,
      `${base}..HEAD`,
    ],
    { cwd: root },
  );
  if (result.code !== 0)
    throw new Error(`git log failed: ${result.stderr.trim()}`);
  return result.stdout
    .split(RECORD_START)
    .filter((chunk) => chunk.includes(FIELD))
    .map((chunk) => {
      const [header = '', ...paths] = chunk.split('\n');
      const [sha = '', roles = ''] = header.split(FIELD);
      return {
        sha,
        roles: roles
          .split(',')
          .map((role) => role.trim().toLowerCase())
          .filter((role) => role !== ''),
        files: paths.filter((path) => path !== ''),
      };
    });
}

/** Red files in the work tree, at the base, or touched by a branch commit. */
async function redFiles(
  root: string,
  base: string,
  commits: readonly Commit[],
): Promise<string[]> {
  const atBase = await exec(
    ['git', 'ls-tree', '-r', '--name-only', base, '--', SPECS_DIR],
    { cwd: root },
  );
  const candidates = [
    ...(await repoFiles(root)),
    ...atBase.stdout.split('\n'),
    ...commits.flatMap((commit) => commit.files),
  ];
  return [...new Set(candidates.filter(isRedFile))].toSorted();
}

function isRedFile(path: string): boolean {
  return (
    path.startsWith(`${SPECS_DIR}/`) &&
    path.endsWith(RED_SUFFIX) &&
    !path.slice(SPECS_DIR.length + 1).includes('/')
  );
}

/** True when `now` starts with every line of `old`, in order. */
function startsWith(now: readonly string[], old: readonly string[]): boolean {
  return old.every((line, index) => now[index] === line);
}

function lines(text: string | undefined): string[] {
  return (text ?? '').split('\n').filter((line) => line.trim() !== '');
}

/** Reads files at commits and in the work tree; `undefined` for a file that does not exist. */
function gitReader(root: string): GitReader {
  return {
    text: async (commit, path) => {
      const result = await exec(['git', 'show', `${commit}:${path}`], {
        cwd: root,
      });
      return result.code === 0 ? result.stdout : undefined;
    },
    blob: async (commit, path) => {
      const result = await exec(
        ['git', 'rev-parse', '--verify', '--quiet', `${commit}:${path}`],
        { cwd: root },
      );
      return result.code === 0 ? result.stdout.trim() : undefined;
    },
    worktreeText: async (path) => {
      const file = Bun.file(`${root}/${path}`);
      return (await file.exists()) ? file.text() : undefined;
    },
    worktreeBlob: async (path) => {
      if (!(await Bun.file(`${root}/${path}`).exists())) return undefined;
      const result = await exec(['git', 'hash-object', '--', path], {
        cwd: root,
      });
      return result.code === 0 ? result.stdout.trim() : undefined;
    },
  };
}

interface GitReader {
  readonly text: (commit: string, path: string) => Promise<string | undefined>;
  readonly blob: (commit: string, path: string) => Promise<string | undefined>;
  readonly worktreeText: (path: string) => Promise<string | undefined>;
  readonly worktreeBlob: (path: string) => Promise<string | undefined>;
}

interface Group {
  readonly label: string;
  readonly test: string;
  /** The test file and its support files, each as the first record that named it bound it. */
  readonly bound: readonly BoundFile[];
  readonly newest: RedFileRecord;
}

interface Problem {
  readonly findings: readonly Finding[];
  readonly notices: readonly string[];
}

interface Commit {
  readonly sha: string;
  readonly roles: readonly string[];
  readonly files: readonly string[];
}
