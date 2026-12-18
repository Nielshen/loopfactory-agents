import { afterAll, describe, expect, test } from 'bun:test';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { RedRecord } from '../red/record.ts';
import { checkFixedTests } from './fixed-tests.ts';
import { exec } from './shared.ts';

const TEST = 'tests/sum.test.ts';
const SNAPSHOT = 'tests/__snapshots__/sum.test.ts.snap';
const HELPER = 'tests/helpers/values.ts';
const RECORDS = 'docs/specs/sums.red.jsonl';
const CLEAN = { rule: 'fixed-tests', findings: [], notices: [] };

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map(async (dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function git(root: string, ...args: string[]): Promise<string> {
  const result = await exec(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: root },
  );
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

async function put(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

/** Commits everything with an optional `Loopfactory-Role` trailer; returns the short sha. */
async function commit(
  root: string,
  message: string,
  role?: string,
): Promise<string> {
  await git(root, 'add', '-A');
  const trailer =
    role === undefined ? [] : ['--trailer', `Loopfactory-Role: ${role}`];
  await git(root, 'commit', '-q', '--allow-empty', '-m', message, ...trailer);
  return (await git(root, 'rev-parse', 'HEAD')).slice(0, 7);
}

/** `main` holds a stub and a test helper; HEAD is a feature branch. */
async function repo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lf-test-fixed-tests-'));
  made.push(root);
  await git(root, 'init', '-q', '-b', 'main');
  await put(root, 'src/sum.ts', 'export const sum = (): number => 0;\n');
  await put(root, HELPER, 'export const pair = [1, 2];\n');
  await commit(root, 'init');
  await git(root, 'switch', '-q', '-c', 'feat/x');
  return root;
}

/**
 * Writes the test and appends a red record of it as it is on disk, binding
 * its (absent) snapshot and the helper.
 */
async function redTest(
  root: string,
  content = 'test one\n',
  verdict: RedRecord['verdict'] = 'red',
): Promise<void> {
  await put(root, TEST, content);
  const record: RedRecord = {
    task: 'T1',
    commit: await git(root, 'rev-parse', 'HEAD'),
    runner: 'bun 1.4.5',
    verdict,
    files: [
      {
        path: TEST,
        blob: await git(root, 'hash-object', TEST),
        verdict,
        support: [
          { path: SNAPSHOT, blob: '' },
          { path: HELPER, blob: await git(root, 'hash-object', HELPER) },
        ],
        ...(verdict === 'red' ? {} : { reason: 'passed' }),
      },
    ],
    tests: [
      {
        file: TEST,
        name: 'one',
        outcome: verdict === 'red' ? 'assertion' : 'passed',
        message: '',
      },
    ],
  };
  await mkdir(join(root, 'docs/specs'), { recursive: true });
  await appendFile(join(root, RECORDS), `${JSON.stringify(record)}\n`);
}

/** A red test committed by its author: the usual start of a task. */
async function redRepo(): Promise<string> {
  const root = await repo();
  await redTest(root);
  await commit(root, 'test: red', 'test-implementer');
  return root;
}

/** Exactly one finding, and it holds `text`. */
function expectOne(found: readonly string[], text: string): void {
  expect(found).toHaveLength(1);
  expect(found[0]).toContain(text);
}

async function messages(root: string): Promise<string[]> {
  return (await checkFixedTests(root, {})).findings.map(
    (finding) => finding.message,
  );
}

describe('checkFixedTests', () => {
  test('passes without a notice when the branch adds no red record', async () => {
    const root = await repo();
    await put(root, 'src/sum.ts', 'changed\n');
    await commit(root, 'feat: change', 'implementer');
    expect(await checkFixedTests(root, {})).toEqual(CLEAN);
  });

  test('passes when the implementer changes only the code after the red run', async () => {
    const root = await redRepo();
    await put(root, 'src/sum.ts', 'export const sum = (): number => 3;\n');
    await commit(root, 'feat: green', 'implementer');
    expect(await checkFixedTests(root, {})).toEqual(CLEAN);
  });

  test('is red when an implementer commit changes the task test after its red run', async () => {
    const root = await redRepo();
    await put(root, TEST, 'test one, weakened\n');
    const sha = await commit(root, 'feat: green', 'implementer');
    const result = await checkFixedTests(root, {});
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.file).toBe(TEST);
    expect(result.findings[0]?.message).toContain(
      `sums T1: ${TEST}: commit ${sha} changed it after its red run without \`Loopfactory-Role: test-implementer\``,
    );
  });

  test('is red, fail-closed, when a commit without a role changes the test', async () => {
    const root = await redRepo();
    await put(root, TEST, 'test one, reformatted\n');
    const sha = await commit(root, 'style: format');
    expectOne(
      await messages(root),
      `commit ${sha} changed it after its red run`,
    );
  });

  test('is red when an implementer commit deletes the task test', async () => {
    const root = await redRepo();
    await rm(join(root, TEST));
    await commit(root, 'feat: drop', 'implementer');
    expect(await messages(root)).toHaveLength(1);
  });

  test('binds the snapshot and the helpers: creating one or editing the other is red', async () => {
    const root = await redRepo();
    await put(root, SNAPSHOT, 'exports[`one`] = `3`;\n');
    await put(root, HELPER, 'export const pair = [0, 0];\n');
    await commit(root, 'feat: green', 'implementer');
    const found = await messages(root);
    expect(found).toHaveLength(2);
    expect(found.join('\n')).toContain(`(bound ${SNAPSHOT})`);
    expect(found.join('\n')).toContain(`(bound ${HELPER})`);
  });

  test('lets the test author change the test after its red run', async () => {
    const root = await redRepo();
    await put(root, TEST, 'test one, corrected\n');
    await commit(root, 'test: fix the expected value', 'test-implementer');
    expect(await checkFixedTests(root, {})).toEqual(CLEAN);
  });

  test('the first record binds: a newer record cannot move the red point past an implementer change', async () => {
    const root = await redRepo();
    await put(root, TEST, 'test one, weakened\n');
    const sha = await commit(root, 'feat: green', 'implementer');
    await redTest(root, 'test one, weakened\n');
    await commit(root, 'chore: record');
    expectOne(
      await messages(root),
      `commit ${sha} changed it after its red run`,
    );
  });

  test('red records only grow: an edited or emptied red file is red, also from the implementer', async () => {
    const root = await redRepo();
    await put(root, RECORDS, '');
    await put(root, TEST, 'test one, weakened\n');
    const sha = await commit(root, 'feat: green', 'implementer');
    const found = await messages(root);
    expect(found).toContain(
      `implementer commit ${sha} changed ${RECORDS}: red records are written by red for the test author, never by the implementer`,
    );
    expect(found).toContain(
      `commit ${sha} edited or removed red records in ${RECORDS}: red records only grow`,
    );
    expect(found.join('\n')).toContain(
      `${RECORDS} lost records a branch commit added`,
    );
  });

  test('is red when the version red ran on first appears in an implementer commit', async () => {
    const root = await repo();
    await redTest(root);
    await git(root, 'add', RECORDS);
    await git(root, 'commit', '-q', '-m', 'chore: record only');
    const sha = await commit(root, 'feat: tests and code', 'implementer');
    expect(await messages(root)).toEqual([
      `sums T1: ${TEST}: the version red ran on first appears in implementer commit ${sha}`,
    ]);
  });

  test('is red when a merge commit changes a bound test', async () => {
    const root = await redRepo();
    await git(root, 'switch', '-q', '-c', 'side');
    await put(root, 'src/sum.ts', 'export const sum = (): number => 1;\n');
    await commit(root, 'feat: side', 'implementer');
    await git(root, 'switch', '-q', 'feat/x');
    await put(root, 'src/other.ts', 'export const other = 1;\n');
    await commit(root, 'feat: other', 'implementer');
    await git(root, 'merge', '-q', '--no-ff', '--no-commit', 'side');
    await put(root, TEST, 'test one, changed in the merge\n');
    await git(root, 'add', '-A');
    await git(
      root,
      'commit',
      '-q',
      '-m',
      'merge side',
      '--trailer',
      'Loopfactory-Role: test-implementer',
    );
    expectOne(await messages(root), 'it was changed in a merge commit');
  });

  test('names a change not committed yet, and a changed bunfig.toml, in notices', async () => {
    const root = await redRepo();
    await put(root, 'bunfig.toml', '[test]\npreload = ["./tests/setup.ts"]\n');
    await commit(root, 'chore: preload', 'implementer');
    await put(root, TEST, 'test one, edited\n');
    const result = await checkFixedTests(root, {});
    expect(result.findings).toEqual([]);
    expect(result.notices).toEqual([
      `sums T1: ${TEST}: changed after its red run and not committed yet`,
      'bunfig.toml changed on this branch: it can change how the bound tests run (preload, test root, exclude)',
    ]);
  });

  test('is red when the newest red run of a test was rejected', async () => {
    const root = await repo();
    await redTest(root, 'test one\n', 'rejected');
    await commit(root, 'test: red', 'test-implementer');
    expectOne(await messages(root), 'its newest red run was rejected (passed)');
  });

  test('a newer red run decides the verdict; the author may fix the test before committing', async () => {
    const root = await repo();
    await redTest(root, 'test one, passes\n', 'rejected');
    await commit(root, 'test: first try', 'test-implementer');
    await redTest(root, 'test one, fails\n');
    await commit(root, 'test: red', 'test-implementer');
    expect(await messages(root)).toEqual([]);
  });

  test('is red when no commit holds the test as red first ran it', async () => {
    const root = await repo();
    await redTest(root, 'test one\n');
    await put(root, TEST, 'test one, changed before the commit\n');
    await commit(root, 'test: red', 'test-implementer');
    expectOne(
      await messages(root),
      'no commit holds the file as red first ran it',
    );
  });

  test('names tests that red ran on but nobody committed yet in a notice', async () => {
    const root = await repo();
    await redTest(root);
    const result = await checkFixedTests(root, {});
    expect(result.findings).toEqual([]);
    expect(result.notices).toEqual([
      `sums T1: ${TEST}: the version red ran on is not committed yet`,
    ]);
  });

  test('ignores red records that are already on the base branch', async () => {
    const root = await repo();
    await git(root, 'switch', '-q', 'main');
    await redTest(root);
    await commit(root, 'test: red', 'test-implementer');
    await git(root, 'switch', '-q', '-c', 'feat/later');
    await put(root, TEST, 'test one, refactored later\n');
    await commit(root, 'refactor: tests', 'implementer');
    expect(await messages(root)).toEqual([]);
  });

  test('reports a malformed record file as a finding', async () => {
    const root = await repo();
    await put(root, RECORDS, 'not json\n');
    const result = await checkFixedTests(root, {});
    expect(result.findings).toEqual([
      { file: RECORDS, message: `${RECORDS}:1: not JSON` },
    ]);
  });

  test('skips with a notice when there is no base branch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-fixed-tests-'));
    made.push(root);
    await git(root, 'init', '-q', '-b', 'feat/x');
    const result = await checkFixedTests(root, {});
    expect(result.findings).toEqual([]);
    expect(result.notices[0]).toContain('no base branch found');
  });
});
