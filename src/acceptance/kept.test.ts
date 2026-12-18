import { afterAll, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';
import { codeKey, keptFiles, keptFixture, readKept } from './kept.ts';
import type { KeptRequest } from './kept.ts';

const base = realpathSync(
  mkdtempSync(join(tmpdir(), 'lf-test-acceptance-kept-')),
);
afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

let dirs = 0;

function request(
  overrides: Partial<KeptRequest<{ n: number }>> & {
    builds: number[];
    lines: string[];
  },
): KeptRequest<{ n: number }> {
  dirs += overrides.dir === undefined ? 1 : 0;
  return {
    dir: overrides.dir ?? join(base, `kept-${String(dirs)}`),
    slug: 'signin',
    name: 'accounts',
    rebuild: false,
    code: () => Promise.resolve({ key: 'tree-1', dirty: false }),
    build: async (dir) => {
      overrides.builds.push(1);
      writeFileSync(join(dir, 'state.json'), '{}');
      return Promise.resolve({ n: overrides.builds.length });
    },
    log: (line) => overrides.lines.push(line),
    ...overrides,
  };
}

describe('keptFixture', () => {
  test('builds once, keeps the answer and state, and reuses them on the same code', async () => {
    const builds: number[] = [];
    const lines: string[] = [];
    const dir = join(base, 'reuse');
    expect(await keptFixture(request({ dir, builds, lines }))).toEqual({
      n: 1,
    });
    expect(existsSync(join(dir, 'signin', 'accounts', 'state.json'))).toBe(
      true,
    );
    expect(await keptFixture(request({ dir, builds, lines }))).toEqual({
      n: 1,
    });
    expect(builds).toHaveLength(1);
  });

  test('builds again for other code, saying why, and with --rebuild', async () => {
    const builds: number[] = [];
    const lines: string[] = [];
    const dir = join(base, 'stale');
    await keptFixture(request({ dir, builds, lines }));
    const other = await keptFixture(
      request({
        dir,
        builds,
        lines,
        code: () => Promise.resolve({ key: 'tree-2', dirty: false }),
      }),
    );
    expect(other).toEqual({ n: 2 });
    expect(lines.join('\n')).toContain('built from other code');
    expect(
      await keptFixture(
        request({
          dir,
          builds,
          lines,
          code: () => Promise.resolve({ key: 'tree-2', dirty: false }),
          rebuild: true,
        }),
      ),
    ).toEqual({ n: 3 });
  });

  test('keeps nothing while the code has uncommitted changes', async () => {
    const builds: number[] = [];
    const lines: string[] = [];
    const dir = join(base, 'dirty');
    const dirty = () => Promise.resolve({ key: 'tree-1', dirty: true });
    await keptFixture(request({ dir, builds, lines, code: dirty }));
    await keptFixture(request({ dir, builds, lines, code: dirty }));
    expect(builds).toHaveLength(2);
    expect(existsSync(keptFiles(dir, 'signin', 'accounts').answer)).toBe(false);
    expect(lines.join('\n')).toContain('uncommitted changes');
  });

  test('refuses an answer that is not plain JSON, and a bad name', async () => {
    const builds: number[] = [];
    const lines: string[] = [];
    expect(
      await failure(
        keptFixture({
          ...request({ builds, lines }),
          build: () => Promise.resolve({ n: new Date(0) }) as never,
        }),
      ),
    ).toContain('plain JSON');
    expect(
      await failure(keptFixture(request({ builds, lines, name: 'Bad Name' }))),
    ).toContain('not a fixture name');
  });
});

describe('keptFiles', () => {
  test('keeps slug and name apart, so dashed names never collide', () => {
    expect(keptFiles('/k', 'a-b', 'c')).not.toEqual(
      keptFiles('/k', 'a', 'b-c'),
    );
    expect(keptFiles('/k', 'signin', 'accounts')).toEqual({
      answer: '/k/signin/accounts.json',
      state: '/k/signin/accounts',
    });
  });
});

describe('readKept', () => {
  test('calls a foreign file stale and a missing one absent', async () => {
    const files = keptFiles(join(base, 'read'), 'a', 'b');
    expect(await readKept(files, 'k')).toBeUndefined();
    rmSync(join(base, 'read'), { recursive: true, force: true });
    await Bun.write(files.answer, '{"something":"else"}');
    expect(await readKept(files, 'k')).toEqual({
      stale: `${files.answer} is no kept fixture`,
    });
  });
});

describe('codeKey', () => {
  test('changes with a commit to the key paths and sees uncommitted changes', async () => {
    const repo = join(base, 'repo');
    const git = async (...args: string[]): Promise<void> => {
      const result = await exec(
        ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
        { cwd: repo },
      );
      if (result.code !== 0) throw new Error(result.stderr);
    };
    await Bun.write(join(repo, 'src', 'app.ts'), 'one\n');
    await Bun.write(join(repo, 'docs', 'a.md'), 'doc\n');
    await git('init', '-q');
    await git('add', '.');
    await git('commit', '-q', '-m', 'one');
    const first = await codeKey(repo, ['src'], {});
    expect(first.dirty).toBe(false);
    await Bun.write(join(repo, 'docs', 'a.md'), 'changed\n');
    expect(await codeKey(repo, ['src'], {})).toEqual(first);
    expect((await codeKey(repo, ['.'], {})).dirty).toBe(true);
    await git('commit', '-q', '-am', 'doc');
    await Bun.write(join(repo, 'tmp', 'acceptance', 'kept', 'a.json'), '{}');
    expect((await codeKey(repo, ['.'], {}, 'tmp/acceptance')).dirty).toBe(
      false,
    );
    expect((await codeKey(repo, ['.'], {})).dirty).toBe(true);
    await Bun.write(join(repo, 'src', 'app.ts'), 'two\n');
    expect((await codeKey(repo, ['src'], {})).dirty).toBe(true);
    await git('commit', '-q', '-am', 'two');
    const second = await codeKey(repo, ['src'], {});
    expect(second.dirty).toBe(false);
    expect(second.key).not.toBe(first.key);
    expect(await failure(codeKey(repo, ['missing'], {}))).toContain(
      "git cannot tell the code's version",
    );
  });
});

/** The message `promise` rejects with; empty when it resolves. */
async function failure(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => '',
    (error: unknown) =>
      error instanceof Error ? error.message : String(error),
  );
}
