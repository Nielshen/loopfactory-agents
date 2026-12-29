/**
 * A fake `gh` for tests, run as `bun fake-gh.ts <args>` through a `gh`
 * script on the fixture's `PATH`. It keeps pull requests in the JSON file
 * `$FAKE_GH_STATE` and reads heads from the bare origin repo beside it; a
 * squash merge writes a real squash commit to the origin's `main`. Every
 * call is appended to `$FAKE_GH_STATE.calls`. It never reaches the network.
 */
import { appendFile, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';

const statePath = process.env.FAKE_GH_STATE ?? '';
/** The repo owner when the state names none; every PR's author and pusher by default. */
const FAKE_OWNER: FakeUser = { id: 1001, login: 'octo' };
const GREEN_CHECK = {
  name: 'check / check',
  status: 'COMPLETED',
  conclusion: 'SUCCESS',
};
const PENDING_CHECK = { name: 'check / check', status: 'IN_PROGRESS' };
const args = process.argv.slice(2);
// The wrapper starts Bun in `/` (fast) and names the caller's directory.
if (process.env.FAKE_GH_CWD !== undefined)
  process.chdir(process.env.FAKE_GH_CWD);
await appendFile(`${statePath}.calls`, `${JSON.stringify(args)}\n`);
process.exit(await main());

async function main(): Promise<number> {
  const state = JSON.parse(await readFile(statePath, 'utf8')) as FakeState;
  const [group, verb] = args;
  if (group === 'api') return api(state);
  if (group !== 'pr') return fail(`fake gh: unknown command ${args.join(' ')}`);
  if (verb === 'view') return view(state);
  if (verb === 'list') return list(state);
  if (verb === 'edit') return edit(state);
  if (verb === 'merge') return merge(state);
  if (verb === 'create') return create(state);
  if (verb === 'ready') return ready(state);
  return fail(`fake gh: unknown pr command ${verb ?? ''}`);
}

async function view(state: FakeState): Promise<number> {
  const ref =
    args[2] !== undefined && !args[2].startsWith('-')
      ? args[2]
      : await currentBranch();
  const pr = find(state, ref);
  if (pr === undefined)
    return fail(`no pull requests found for branch "${ref}"`);
  if (pr.viewsSinceEdit !== undefined) {
    pr.viewsSinceEdit += 1;
    await save(state);
  }
  console.log(JSON.stringify(await describe(state, pr)));
  return 0;
}

async function list(state: FakeState): Promise<number> {
  const base = flag('--base');
  const head = flag('--head');
  const wanted = flag('--state') ?? 'open';
  const prs = state.prs.filter(
    (pr) =>
      (base === undefined || pr.baseRefName === base) &&
      (head === undefined || pr.headRefName === head) &&
      (wanted === 'all' || pr.state === wanted.toUpperCase()),
  );
  // Newest first and 30 unless told otherwise, as `gh` does.
  const shown = prs
    .toSorted((a, b) => b.number - a.number)
    .slice(0, Number(flag('--limit') ?? 30));
  const described = await Promise.all(shown.map((pr) => describe(state, pr)));
  // The one filter the harness asks for (`openUrlOf`).
  if (flag('--jq') === '.[0].url // ""') {
    console.log(described[0]?.url ?? '');
    return 0;
  }
  console.log(JSON.stringify(described));
  return 0;
}

async function create(state: FakeState): Promise<number> {
  const number = state.prs.length + 1;
  state.prs.push({
    number,
    title: flag('--title') ?? '',
    body: flag('--body') ?? '',
    baseRefName: flag('--base') ?? 'main',
    headRefName: flag('--head') ?? '',
    state: 'OPEN',
    isDraft: args.includes('--draft'),
  });
  await save(state);
  console.log(`https://github.invalid/example/app/pull/${number}`);
  return 0;
}

async function ready(state: FakeState): Promise<number> {
  const at = state.prs.findIndex((pr) => String(pr.number) === args[2]);
  const pr = state.prs[at];
  if (pr === undefined) return fail('no such PR');
  state.prs[at] = { ...pr, isDraft: false };
  await save(state);
  return 0;
}

async function edit(state: FakeState): Promise<number> {
  const pr = find(state, args[2] ?? '');
  if (pr === undefined) return fail('no such PR');
  const bodyFile = flag('--body-file');
  if (bodyFile !== undefined) pr.body = await readFile(bodyFile, 'utf8');
  const base = flag('--base');
  if (base !== undefined) pr.baseRefName = base;
  await save(state);
  return 0;
}

async function merge(state: FakeState): Promise<number> {
  const pr = find(state, args[2] ?? '');
  if (pr?.state !== 'OPEN') return fail('not open');
  if (state.mergeHangsBefore === true) await Bun.sleep(state.mergeHangsMs ?? 0);
  const head = await git(state.origin, [
    'rev-parse',
    `refs/heads/${pr.headRefName}`,
  ]);
  if (head !== flag('--match-head-commit'))
    return fail('head commit does not match');
  const dir = await testTempDir('fake-gh-');
  try {
    await git(dir, ['clone', '--quiet', state.origin, 'repo']);
    const repo = join(dir, 'repo');
    await git(repo, ['merge', '--squash', `origin/${pr.headRefName}`]);
    // An edit made on GitHub at merge time: the squash holds more than the head.
    if (state.squashExtra !== undefined) {
      await writeFile(
        join(repo, state.squashExtra.file),
        state.squashExtra.text,
      );
      await git(repo, ['add', state.squashExtra.file]);
    }
    await git(repo, ['commit', '--quiet', '-m', `${pr.title} (#${pr.number})`]);
    await git(repo, ['push', '--quiet', 'origin', 'main']);
    pr.mergeCommit = await git(repo, ['rev-parse', 'HEAD']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  pr.state = 'MERGED';
  pr.mergedHead = head;
  if (state.retarget === true)
    for (const child of state.prs)
      if (child.state === 'OPEN' && child.baseRefName === pr.headRefName)
        child.baseRefName = 'main';
  await save(state);
  // GitHub merged, but the call does not come back (a slow answer).
  if (state.mergeHangsBefore !== true && state.mergeHangsMs !== undefined)
    await Bun.sleep(state.mergeHangsMs);
  return 0;
}

async function api(state: FakeState): Promise<number> {
  if (args[1] === '-X' && args[2] === 'PATCH') return patch(state);
  if (args[1] === '-X' && args[2] === 'DELETE') return deleteRef(state);
  const path = args[1] ?? '';
  if (path === 'repos/{owner}/{repo}') {
    console.log(
      JSON.stringify({
        owner: owner(state),
        default_branch: state.defaultBranch ?? 'main',
      }),
    );
    return 0;
  }
  const pull = /^repos\/\{owner\}\/\{repo\}\/pulls\/(\d+)$/.exec(path)?.[1];
  if (pull !== undefined) {
    const pr = find(state, pull);
    if (pr === undefined) return fail('fake gh: no such PR');
    console.log(JSON.stringify({ user: pr.author ?? owner(state) }));
    return 0;
  }
  const ref = /^repos\/\{owner\}\/\{repo\}\/activity\?ref=([^&]+)/.exec(
    path,
  )?.[1];
  if (ref !== undefined) return activity(state, decodeURIComponent(ref));
  const sha = /commits\/([0-9a-f]+)\/pulls/.exec(path)?.[1];
  if (sha === undefined) return fail('fake gh: unknown api path');
  for (const pr of state.prs)
    if (pr.mergeCommit === sha) console.log(pr.number);
  return 0;
}

/** `api -X PATCH repos/{owner}/{repo}/pulls/<n> -F body=@<file>`: the REST edit of a body. */
async function patch(state: FakeState): Promise<number> {
  const number = /^repos\/\{owner\}\/\{repo\}\/pulls\/(\d+)$/.exec(
    args[3] ?? '',
  )?.[1];
  const pr = number === undefined ? undefined : find(state, number);
  if (pr === undefined) return fail('fake gh: no such PR');
  const field = flag('-F');
  if (field?.startsWith('body=@') !== true)
    return fail('fake gh: PATCH takes -F body=@<file>');
  pr.body = await readFile(field.slice('body=@'.length), 'utf8');
  if (state.recheck !== undefined) pr.viewsSinceEdit = 0;
  await save(state);
  return 0;
}

/**
 * `api -X DELETE repos/{owner}/{repo}/git/refs/heads/<branch>`: deletes the
 * branch on the origin and, as GitHub does, closes every open PR based on it.
 */
async function deleteRef(state: FakeState): Promise<number> {
  const encoded = /^repos\/\{owner\}\/\{repo\}\/git\/refs\/heads\/(.+)$/.exec(
    args[3] ?? '',
  )?.[1];
  if (encoded === undefined) return fail('fake gh: unknown DELETE path');
  const branch = encoded.split('/').map(decodeURIComponent).join('/');
  const ref = `refs/heads/${branch}`;
  const exists = await git(state.origin, ['rev-parse', '--verify', ref]).then(
    () => true,
    () => false,
  );
  if (!exists) return fail('gh: Reference does not exist (HTTP 422)');
  await git(state.origin, ['update-ref', '-d', ref]);
  for (const pr of state.prs)
    if (pr.state === 'OPEN' && pr.baseRefName === branch) pr.state = 'CLOSED';
  await save(state);
  return 0;
}

/** One push activity per open PR of the branch: its head, pushed by `pushedBy`. */
async function activity(state: FakeState, ref: string): Promise<number> {
  const branch = ref.replace(/^refs\/heads\//, '');
  const prs = state.prs.filter(
    (pr) => pr.headRefName === branch && pr.state === 'OPEN',
  );
  const entries = await Promise.all(
    prs.map(async (pr) => ({
      activity_type: 'push',
      ref,
      after: await git(state.origin, ['rev-parse', `refs/heads/${branch}`]),
      actor: pr.pushedBy ?? owner(state),
    })),
  );
  console.log(JSON.stringify(entries));
  return 0;
}

async function describe(
  state: FakeState,
  pr: FakePr,
): Promise<Record<string, unknown>> {
  const open = pr.state === 'OPEN';
  const headRefOid = open
    ? await git(state.origin, [
        'rev-parse',
        `refs/heads/${pr.headRefName}`,
      ]).catch(() => '')
    : (pr.mergedHead ?? '');
  const { after, views } = state.recheck ?? { after: 0, views: 0 };
  const seen = pr.viewsSinceEdit ?? 0;
  const isRechecking = seen > after && seen <= after + views;
  return {
    number: pr.number,
    url: `https://github.invalid/example/app/pull/${pr.number}`,
    title: pr.title,
    body: pr.body,
    state: pr.state,
    isDraft: pr.isDraft === true,
    isCrossRepository: pr.isCrossRepository === true,
    baseRefName: pr.baseRefName,
    headRefName: pr.headRefName,
    headRefOid,
    mergeable: 'MERGEABLE',
    mergeStateStatus: isRechecking
      ? 'BLOCKED'
      : (pr.mergeStateStatus ?? 'CLEAN'),
    statusCheckRollup: isRechecking
      ? [PENDING_CHECK]
      : (pr.checks ?? [GREEN_CHECK]),
    ...(pr.mergeCommit === undefined
      ? {}
      : { mergeCommit: { oid: pr.mergeCommit } }),
  };
}

function owner(state: FakeState): FakeUser {
  return state.owner ?? FAKE_OWNER;
}

function find(state: FakeState, ref: string): FakePr | undefined {
  if (/^\d+$/.test(ref))
    return state.prs.find((pr) => pr.number === Number(ref));
  return state.prs
    .filter((pr) => pr.headRefName === ref)
    .toSorted((a, b) => b.number - a.number)[0];
}

function flag(name: string): string | undefined {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
}

async function currentBranch(): Promise<string> {
  return git(process.cwd(), ['branch', '--show-current']);
}

async function git(cwd: string, gitArgs: readonly string[]): Promise<string> {
  const child = Bun.spawn(['git', ...gitArgs], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`git ${gitArgs.join(' ')}: ${err}`);
  return out.trim();
}

async function save(state: FakeState): Promise<void> {
  await writeFile(statePath, JSON.stringify(state, undefined, 2));
}

function fail(message: string): number {
  console.error(message);
  return 1;
}

export interface FakeState {
  /** The bare origin repo. */
  readonly origin: string;
  readonly prs: FakePr[];
  /** Whether a merge retargets the PRs stacked on it to `main`. */
  readonly retarget?: boolean;
  /** A new body starts the check again: pending for `views` views, `after` some that still show the old one. */
  readonly recheck?: { readonly after: number; readonly views: number };
  /** The repo's default branch; default `main`. */
  readonly defaultBranch?: string;
  /** The repo owner; default `octo`, ID 1001. */
  readonly owner?: FakeUser;
  /** `pr merge` hangs this long after merging, or before with `mergeHangsBefore`. */
  readonly mergeHangsMs?: number;
  readonly mergeHangsBefore?: boolean;
  /** A file the next squash adds beyond the PR's head. */
  readonly squashExtra?: { readonly file: string; readonly text: string };
}

export interface FakePr {
  readonly number: number;
  readonly title: string;
  body: string;
  baseRefName: string;
  readonly headRefName: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  readonly isDraft?: boolean;
  readonly isCrossRepository?: boolean;
  /** Default `CLEAN`. */
  readonly mergeStateStatus?: string;
  /** The author; default the owner. */
  readonly author?: FakeUser;
  /** Who pushed the head, in the branch's activity; default the owner. */
  readonly pushedBy?: FakeUser;
  /** `statusCheckRollup` entries; default one green check. */
  readonly checks?: readonly Record<string, string>[];
  /** How often it was viewed since its body changed, with `recheck`. */
  viewsSinceEdit?: number;
  mergeCommit?: string;
  mergedHead?: string;
}

interface FakeUser {
  readonly id: number;
  readonly login: string;
}
