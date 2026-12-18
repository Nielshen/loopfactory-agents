import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from './check/shared.ts';
import { parseRedArgs, red } from './red.ts';
import { formatForPr, parseRedRecords, redFile } from './red/record.ts';
import type { RedRecord } from './red/record.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map(async (dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function put(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

/** A git repo with a stub that returns 0 and no tsconfig, so only Bun runs. */
async function repo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lf-test-red-'));
  made.push(root);
  await exec(['git', 'init', '-q', '-b', 'main'], { cwd: root });
  await put(
    root,
    'src/sum.ts',
    'export function sum(values: readonly number[]): number {\n  return values.length * 0;\n}\n',
  );
  return root;
}

function io(): {
  log: (line: string) => void;
  error: (line: string) => void;
  out: string[];
  err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    log: (line) => out.push(line),
    error: (line) => err.push(line),
    out,
    err,
  };
}

async function records(root: string, slug: string): Promise<RedRecord[]> {
  const path = redFile(slug);
  return parseRedRecords(path, await Bun.file(join(root, path)).text());
}

describe('red', () => {
  test('accepts a test that fails on an assertion and binds it, its snapshot and its helpers by blob id', async () => {
    const root = await repo();
    await put(
      root,
      'tests/helpers/values.ts',
      "import { sum } from '../../src/sum.ts';\n\nexport const pair = [1, 2];\nexport const total = (): number => sum(pair);\n",
    );
    await put(
      root,
      'tests/sum.test.ts',
      "import { expect, test } from 'bun:test';\nimport { total } from './helpers/values.ts';\n\ntest('adds', () => {\n  expect(total()).toBe(3);\n});\n",
    );
    const out = io();
    expect(
      await red(
        ['--spec', 'sums', '--task', 'T1', 'tests/sum.test.ts'],
        out,
        root,
        {},
      ),
    ).toBe(0);
    const [record] = await records(root, 'sums');
    expect(record).toMatchObject({
      task: 'T1',
      verdict: 'red',
      runner: `bun ${Bun.version}`,
    });
    expect(record?.tests).toEqual([
      expect.objectContaining({
        file: 'tests/sum.test.ts',
        name: 'adds',
        outcome: 'assertion',
      }),
    ]);
    const blob = await exec(['git', 'hash-object', 'tests/sum.test.ts'], {
      cwd: root,
    });
    const helper = await exec(
      ['git', 'hash-object', 'tests/helpers/values.ts'],
      {
        cwd: root,
      },
    );
    expect(record?.files).toEqual([
      {
        path: 'tests/sum.test.ts',
        blob: blob.stdout.trim(),
        verdict: 'red',
        support: [
          { path: 'tests/__snapshots__/sum.test.ts.snap', blob: '' },
          { path: 'tests/helpers/values.ts', blob: helper.stdout.trim() },
        ],
      },
    ]);
    expect(out.out.join('\n')).toContain(
      '| tests/sum.test.ts: adds | assertion |',
    );
    expect(existsSync(join(root, 'tests/__snapshots__'))).toBe(false);
    expect(out.out.join('\n')).toContain(
      'recorded in docs/specs/sums.red.jsonl',
    );
  });

  test('rejects a passing test, an import error and a timeout, and still records the run', async () => {
    const root = await repo();
    await put(
      root,
      'tests/pass.test.ts',
      "import { expect, test } from 'bun:test';\n\ntest('passes', () => {\n  expect(1).toBe(1);\n});\n",
    );
    await put(
      root,
      'tests/import.test.ts',
      "import { test } from 'bun:test';\nimport { mean } from '../src/mean.ts';\n\ntest('mean', () => mean());\n",
    );
    await put(
      root,
      'tests/slow.test.ts',
      "import { expect, test } from 'bun:test';\n\ntest('slow', async () => {\n  await Bun.sleep(300);\n  expect(1).toBe(2);\n});\n",
    );
    const out = io();
    const code = await red(
      [
        '--spec',
        'sums',
        '--task',
        'T2',
        '--timeout',
        '30',
        './tests/pass.test.ts',
        'tests/import.test.ts',
        'tests/slow.test.ts',
      ],
      out,
      root,
      {},
    );
    expect(code).toBe(1);
    expect(out.err.join('\n')).toContain('rejected');
    const [record] = await records(root, 'sums');
    expect(record?.verdict).toBe('rejected');
    expect(record?.files.map((file) => [file.path, file.reason])).toEqual([
      ['tests/pass.test.ts', 'passed'],
      ['tests/import.test.ts', 'import'],
      ['tests/slow.test.ts', 'timeout'],
    ]);
  });

  test('refuses a file that does not exist or lies outside the repo', async () => {
    const root = await repo();
    const missing = io();
    expect(
      await red(
        ['--spec', 's', '--task', 'T1', 'tests/none.test.ts'],
        missing,
        root,
        {},
      ),
    ).toBe(2);
    expect(missing.err[0]).toContain('no such test file');
    const outside = io();
    expect(
      await red(
        ['--spec', 's', '--task', 'T1', '../x.test.ts'],
        outside,
        root,
        {},
      ),
    ).toBe(2);
    expect(outside.err[0]).toContain('outside the repo');
  });
});

describe('parseRedArgs', () => {
  test('reads spec, task, timeout and files in any order', () => {
    expect(
      parseRedArgs([
        'a.test.ts',
        '--task',
        'T3',
        '--spec',
        'my-issue',
        '--timeout',
        '200',
        'b.test.ts',
      ]),
    ).toEqual({
      spec: 'my-issue',
      task: 'T3',
      timeoutMs: 200,
      files: ['a.test.ts', 'b.test.ts'],
    });
  });

  test('refuses a missing spec, task or file, a bad task id, slug or timeout, and an unknown flag', () => {
    for (const args of [
      ['--task', 'T1', 'a.test.ts'],
      ['--spec', 's', 'a.test.ts'],
      ['--spec', 's', '--task', 'T1'],
      ['--spec', 's', '--task', 'task-1', 'a.test.ts'],
      ['--spec', '../s', '--task', 'T1', 'a.test.ts'],
      ['--spec', 's', '--task', 'T1', '--timeout', '0', 'a.test.ts'],
      ['--spec', 's', '--task', 'T1', '--watch', 'a.test.ts'],
    ])
      expect(parseRedArgs(args)).toBeUndefined();
  });
});

describe('formatForPr', () => {
  test('lists every test and every file rejected for a reason of its own', () => {
    const text = formatForPr({
      task: 'T1',
      commit: 'abcdef0123',
      runner: 'bun 1.4.5',
      verdict: 'rejected',
      files: [
        { path: 'a.test.ts', blob: 'x', verdict: 'red', support: [] },
        {
          path: 'b.test.ts',
          blob: 'y',
          support: [],
          verdict: 'rejected',
          reason: 'import',
          message: 'error: Cannot find module',
        },
      ],
      tests: [
        {
          file: 'a.test.ts',
          name: 'one | two',
          outcome: 'assertion',
          message:
            'expect(received).toBe(expected)\n\nExpected: 3\nReceived: 0',
        },
      ],
    });
    expect(text).toContain(
      '**Red run of T1** (bun 1.4.5, commit abcdef0): rejected',
    );
    expect(text).toContain(
      String.raw`| a.test.ts: one \| two | assertion | expect(received).toBe(expected) Expected: 3 |`,
    );
    expect(text).toContain(
      '| b.test.ts | import | error: Cannot find module |',
    );
  });
});

describe('parseRedRecords', () => {
  test('names the line of a malformed record', () => {
    expect(() =>
      parseRedRecords('docs/specs/s.red.jsonl', '{"task":"T1"}\n'),
    ).toThrow('docs/specs/s.red.jsonl:1: not a red record');
    expect(() => parseRedRecords('docs/specs/s.red.jsonl', '\nnope\n')).toThrow(
      'docs/specs/s.red.jsonl:2: not JSON',
    );
  });
});
