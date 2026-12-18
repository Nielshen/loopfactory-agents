import { describe, expect, test } from 'bun:test';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from '../check/shared.ts';
import { readCase } from '../eval/case.ts';
import { readHistory } from '../eval/records.ts';
import type { EvalRecord, RunResult } from '../eval/records.ts';
import { WORKTREE, hashCase, hashTargets } from '../eval/targets.ts';
import { parseReleaseArgs, release } from '../release.ts';
import { reanchorPlan } from './reanchor.ts';
import { caseFindings } from './suite.ts';

const pass: RunResult = { pass: true, failed: [] };
const fail: RunResult = { pass: false, failed: ['ok'] };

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

async function addCase(root: string, name: string, tags: string) {
  const dir = `evals/cases/${name}`;
  await put(
    root,
    `${dir}/case.yaml`,
    `name: ${name}\ntags: [${tags}]\nmax_turns: 5\nallowed_tools: [Bash]\n`,
  );
  await put(root, `${dir}/prompt.md`, 'Do it.\n');
  await put(root, `${dir}/fixture.sh`, 'true\n');
  await put(root, `${dir}/checks/ok.ts`, 'process.exit(0);\n');
}

async function greenRecord(
  root: string,
  name: string,
  runs: readonly RunResult[] = [pass, pass, pass],
): Promise<EvalRecord> {
  const { targets } = await readCase(root, name);
  return {
    phase: 'green',
    case: name,
    targets,
    commit: await git(root, 'rev-parse', 'HEAD'),
    text_hash: await hashTargets(root, targets, WORKTREE),
    case_hash: await hashCase(root, name, WORKTREE),
    model: 'claude-opus-5-5',
    runner: 'promptfoo@0.126.0',
    date: '2026-12-11T00:00:00.000Z',
    verdict: runs.every((run) => run.pass) ? 'green' : 'not-green',
    runs,
  };
}

/**
 * An old repo whose two cases ran at its first commit, the records added in
 * a second; and a fresh-history copy of its tree, changed by `edit` first.
 */
async function oldAndFresh(
  edit?: (fresh: string) => Promise<void>,
  runsOfTwo: readonly RunResult[] = [pass, pass, pass],
): Promise<{ readonly old: string; readonly fresh: string }> {
  const old = await mkdtemp(join(tmpdir(), 'lf-test-reanchor-old-'));
  await git(old, 'init', '-q', '-b', 'main');
  await put(
    old,
    '.claude-plugin/plugin.json',
    '{ "name": "demo", "version": "0.1.0", "skills": "./skills/process" }\n',
  );
  await put(old, 'skills/process/alpha/SKILL.md', 'alpha\n');
  await put(old, 'evals/lib/run.sh', 'true\n');
  await addCase(old, 'one', 'skill:alpha');
  await addCase(old, 'two', 'insurance');
  await put(old, 'evals/history.jsonl', '');
  await git(old, 'add', '.');
  await git(old, 'commit', '-q', '-m', 'tree');
  const records = [
    await greenRecord(old, 'one'),
    await greenRecord(old, 'two', runsOfTwo),
  ];
  await put(
    old,
    'evals/history.jsonl',
    records.map((record) => `${JSON.stringify(record)}\n`).join(''),
  );
  await git(old, 'commit', '-q', '-am', 'records');
  const fresh = await mkdtemp(join(tmpdir(), 'lf-test-reanchor-fresh-'));
  await cp(old, fresh, { recursive: true });
  await rm(join(fresh, '.git'), { recursive: true });
  await edit?.(fresh);
  await git(fresh, 'init', '-q', '-b', 'main');
  await git(fresh, 'add', '.');
  await git(fresh, 'commit', '-q', '-m', 'fresh');
  return { old, fresh };
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      log: (line: string) => out.push(line),
      error: (line: string) => err.push(line),
    },
    out,
  };
}

describe('release reanchor', () => {
  test('moves the deciding green record of every identical case to HEAD', async () => {
    const { old, fresh } = await oldAndFresh();
    expect([
      ...(await caseFindings(fresh, await readHistory(fresh))).keys(),
    ]).toEqual(['one', 'two']);
    const run = io();
    expect(await release(['reanchor', old], run.io, fresh)).toBe(0);
    expect(run.out.at(-1)).toContain('2 record(s) would move');
    expect(await readFile(join(fresh, 'evals/history.jsonl'), 'utf8')).toBe(
      await readFile(join(old, 'evals/history.jsonl'), 'utf8'),
    );
    expect(await release(['reanchor', old, '--write'], run.io, fresh)).toBe(0);
    expect(run.out.at(-1)).toContain('moved 2 record(s)');
    const head = await git(fresh, 'rev-parse', 'HEAD');
    const records = await readHistory(fresh);
    expect(records.map((record) => record.commit)).toEqual([head, head]);
    const oldTree = await git(old, 'rev-parse', 'HEAD~1');
    expect(
      records.map(
        (record) =>
          (record as unknown as Record<string, unknown>).reanchored_from,
      ),
    ).toEqual([oldTree, oldTree]);
    expect((await caseFindings(fresh, records)).size).toBe(0);
  });

  test('moves a record whose commit is in the clone but not reachable from HEAD', async () => {
    const { old, fresh } = await oldAndFresh();
    await git(fresh, 'fetch', '-q', old, 'main');
    const run = io();
    expect(await release(['reanchor', old], run.io, fresh)).toBe(0);
    expect(run.out.at(-1)).toContain('2 record(s) would move');
  });

  test('keeps a record when a runner input differs by one byte', async () => {
    const { old, fresh } = await oldAndFresh(async (dir) =>
      put(dir, 'evals/lib/run.sh', 'true \n'),
    );
    const { steps } = await reanchorPlan(fresh, old);
    expect(steps.every((step) => step.from === undefined)).toBe(true);
    expect(steps[0]?.reason).toContain('byte-identical');
  });

  test('keeps a case whose text changed and one whose newest record is not green', async () => {
    const { old, fresh } = await oldAndFresh(
      async (dir) => put(dir, 'skills/process/alpha/SKILL.md', 'alpha!\n'),
      [pass, fail, pass],
    );
    const { steps } = await reanchorPlan(fresh, old);
    expect(steps).toEqual([
      { case: 'one', reason: 'no green record on the case and text here' },
      {
        case: 'two',
        reason: 'the newest record on these inputs is not green (line 2)',
      },
    ]);
  });

  test('refuses a tree with changes beside the history file', async () => {
    const { old, fresh } = await oldAndFresh();
    await put(fresh, 'evals/lib/run.sh', 'false\n');
    const error = await reanchorPlan(fresh, old).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(String(error)).toContain('commit these first');
  });

  test('parses its arguments', () => {
    expect(parseReleaseArgs(['reanchor', '../old'])).toEqual({
      mode: 'reanchor',
      from: '../old',
      write: false,
    });
    expect(parseReleaseArgs(['reanchor', '../old', '--write'])).toEqual({
      mode: 'reanchor',
      from: '../old',
      write: true,
    });
    expect(parseReleaseArgs(['reanchor', '../old', '--force'])).toBeUndefined();
  });
});
