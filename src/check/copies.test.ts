import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkCopies, compareCopy } from './copies.ts';
import type { CopyPair } from './copies.ts';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    dirs
      .splice(0)
      .map(async (dir) => rm(dir, { recursive: true, force: true })),
  );
});

/** A repo of the given files; returns its root and its file list. */
async function repo(
  files: Record<string, string>,
): Promise<{ root: string; files: string[] }> {
  const root = await mkdtemp(join(tmpdir(), 'loopfactory-copies-'));
  dirs.push(root);
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }),
  );
  return { root, files: Object.keys(files).toSorted() };
}

async function findings(
  files: Record<string, string>,
  copies: readonly CopyPair[],
): Promise<{ file?: string; line?: number; message: string }[]> {
  const made = await repo(files);
  return [...(await checkCopies(made.root, copies, made.files)).findings];
}

const KIT = 'one\ntwo\nthree\n';
const pair = (source: string, copy: string, regions = false): CopyPair => ({
  source,
  copy,
  regions,
});

describe('copies', () => {
  test('identical copies pass, paired by path below the glob', async () => {
    expect(
      await findings(
        {
          'a/kit/x.ts': KIT,
          'a/kit/sub/.hidden': 'h\n',
          'b/kit/x.ts': KIT,
          'b/kit/sub/.hidden': 'h\n',
        },
        [pair('a/kit/**', 'b/kit/**')],
      ),
    ).toEqual([]);
  });

  test('no pairs: green without reading the repo', async () => {
    const result = await checkCopies('/nonexistent', []);
    expect(result.findings).toEqual([]);
  });

  test('a drifted copy fails with the first differing line', async () => {
    expect(
      await findings({ 'a/x.ts': KIT, 'b/x.ts': 'one\nTWO\nthree\n' }, [
        pair('a/x.ts', 'b/x.ts'),
      ]),
    ).toEqual([
      {
        file: 'b/x.ts',
        line: 2,
        message:
          'drifted from its source a/x.ts; first difference: source line 2 "two", copy line 2 "TWO". Copy the source over it, or declare the pair with regions and mark the copy’s own lines',
      },
    ]);
  });

  test('a shorter copy names the end of the file', async () => {
    const [finding] = await findings(
      { 'a/kit/x.ts': KIT, 'b/kit/x.ts': 'one\ntwo\n' },
      [pair('a/kit/**', 'b/kit/**')],
    );
    expect(finding?.message).toContain('source line 3 "three", copy line 3 ""');
    const [ended] = compareCopy(
      'a',
      Buffer.from('one\ntwo'),
      'b',
      Buffer.from('one'),
      false,
    );
    expect(ended?.message).toContain('source line 2 "two", copy at its end');
  });

  test('a changed line ending is a drift', () => {
    const [finding] = compareCopy(
      'a',
      Buffer.from('one\n'),
      'b',
      Buffer.from('one\r\n'),
      false,
    );
    expect(finding?.message).toContain(
      'source line 1 "one", copy line 1 "one\\r"',
    );
  });

  test('a marked region may differ, be dropped or be added by the copy', async () => {
    const source = 'one\n// lf:own-begin\nsource own\n// lf:own-end\ntwo\n';
    expect(
      await findings(
        {
          'a/x.ts': source,
          'b/x.ts':
            'one\n// lf:own-begin\ncopy own\nmore\n// lf:own-end\ntwo\n',
          'c/x.ts': 'one\ntwo\n',
          'd/x.ts': 'one\ntwo\n# lf:own-begin\nextra\n# lf:own-end\n',
        },
        [
          pair('a/x.ts', 'b/x.ts', true),
          pair('a/x.ts', 'c/x.ts', true),
          pair('a/x.ts', 'd/x.ts', true),
        ],
      ),
    ).toEqual([]);
  });

  test('outside its regions a copy must still match', async () => {
    expect(
      await findings(
        {
          'a/x.ts': 'one\n// lf:own-begin\nown\n// lf:own-end\ntwo\n',
          'b/x.ts': 'one\n// lf:own-begin\nmine\n// lf:own-end\n2\n',
        },
        [pair('a/x.ts', 'b/x.ts', true)],
      ),
    ).toEqual([
      {
        file: 'b/x.ts',
        line: 5,
        message:
          'drifted from its source a/x.ts outside the lf:own regions; first difference: source line 5 "two", copy line 5 "2". Copy the source over it',
      },
    ]);
  });

  test('without regions a marked region is compared byte for byte', async () => {
    const result = await findings(
      {
        'a/x.ts': '// lf:own-begin\na\n// lf:own-end\n',
        'b/x.ts': '// lf:own-begin\nb\n// lf:own-end\n',
      },
      [pair('a/x.ts', 'b/x.ts')],
    );
    expect(result.map((finding) => finding.line)).toEqual([2]);
  });

  test('unbalanced markers are red', () => {
    const lines = (text: string): (number | undefined)[] =>
      compareCopy('a', Buffer.from('x\n'), 'b', Buffer.from(text), true).map(
        (finding) => finding.line,
      );
    expect(lines('lf:own-begin\nlf:own-begin\nlf:own-end\n')).toEqual([2]);
    expect(lines('x\nlf:own-end\n')).toEqual([2]);
    expect(lines('x\nlf:own-begin\ny\n')).toEqual([2]);
  });

  test('a missing file fails', async () => {
    expect(
      await findings({ 'a/x.ts': KIT }, [
        pair('a/x.ts', 'b/x.ts'),
        pair('c/x.ts', 'a/x.ts'),
      ]),
    ).toEqual([
      {
        file: 'b/x.ts',
        message: 'b/x.ts is missing: copies pairs a/x.ts with b/x.ts',
      },
      {
        file: 'c/x.ts',
        message: 'c/x.ts is missing: copies pairs c/x.ts with a/x.ts',
      },
    ]);
  });

  test('a glob pair fails on a file missing on either side', async () => {
    expect(
      await findings(
        {
          'a/kit/x.ts': KIT,
          'a/kit/gone.ts': KIT,
          'b/kit/x.ts': KIT,
          'b/kit/extra.ts': KIT,
        },
        [pair('a/kit/**', 'b/kit/**')],
      ),
    ).toEqual([
      {
        file: 'b/kit/gone.ts',
        message:
          'b/kit/gone.ts is missing: it is the copy of a/kit/gone.ts (b/kit/**)',
      },
      {
        file: 'b/kit/extra.ts',
        message:
          'b/kit/extra.ts has no source: a/kit/extra.ts does not exist (a/kit/**); delete the copy or add the source',
      },
    ]);
  });

  test('a source glob that matches nothing fails', async () => {
    expect(
      await findings({ 'b/kit/x.ts': KIT }, [pair('a/kit/**', 'b/kit/**')]),
    ).toEqual([{ message: 'copies: the source a/kit/** matches no file' }]);
  });

  test('without a file list it reads what git tracks', async () => {
    const made = await repo({ 'a/x.ts': KIT, 'b/x.ts': 'drift\n' });
    const init = Bun.spawnSync(['git', 'init', '-q', '.'], { cwd: made.root });
    expect(init.exitCode).toBe(0);
    const result = await checkCopies(made.root, [pair('a/x.ts', 'b/x.ts')]);
    expect(result.findings.map((finding) => finding.file)).toEqual(['b/x.ts']);
  });
});
