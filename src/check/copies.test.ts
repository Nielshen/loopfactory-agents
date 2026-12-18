import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { testPrefix } from '../machine/temp-prefixes.ts';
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
  const root = await mkdtemp(join(tmpdir(), testPrefix('copies-')));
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

  test('a marked region may differ in content and length', async () => {
    expect(
      await findings(
        {
          'a/x.ts': 'one\n// lf:own-begin\nsource own\n// lf:own-end\ntwo\n',
          'b/x.ts':
            'one\n// lf:own-begin\ncopy own\nmore\n// lf:own-end\ntwo\n',
          'c/x.md': 'a\nb\n<!-- lf:own-begin -->\nmine\n<!-- lf:own-end -->\n',
          'd/x.md': 'a\nb\n<!-- lf:own-begin -->\nyours\n<!-- lf:own-end -->\n',
        },
        [pair('a/x.ts', 'b/x.ts', true), pair('c/x.md', 'd/x.md', true)],
      ),
    ).toEqual([]);
  });

  test('a copy cannot drop, move or add a region: marker lines are compared', () => {
    const source = Buffer.from(
      'one\n// lf:own-begin\nown\n// lf:own-end\ntwo\n',
    );
    const line = (copy: string): number | undefined =>
      compareCopy('a', source, 'b', Buffer.from(copy), true)[0]?.line;
    expect(line('one\ntwo\n')).toBe(2);
    expect(line('one\n# lf:own-begin\nown\n# lf:own-end\ntwo\n')).toBe(2);
    expect(
      line(
        'one\n// lf:own-begin\nown\n// lf:own-end\ntwo\n// lf:own-begin\nx\n// lf:own-end\n',
      ),
    ).toBe(6);
  });

  test('a marker in a string or on a code line opens no region', () => {
    const inString = Buffer.from(
      "s = 'lf:own-begin'\nsafe()\nt = 'lf:own-end'\n",
    );
    const [string] = compareCopy(
      'a',
      inString,
      'b',
      Buffer.from("s = 'lf:own-begin'\nevil()\nt = 'lf:own-end'\n"),
      true,
    );
    expect(string?.line).toBe(2);
    const onCode = (value: number): Buffer =>
      Buffer.from(
        `x = ${value}; // lf:own-begin\nown\nx = ${value}; // lf:own-end\nfoo\nbar\n`,
      );
    const [code] = compareCopy('a', onCode(1), 'b', onCode(2), true);
    expect(code?.line).toBe(1);
    expect(code?.message).toContain(
      '"x = 1; // lf:own-begin", copy line 1 "x = 2; // lf:own-begin"',
    );
  });

  test('with regions a BOM, a bad byte, CRLF and the final newline still count', () => {
    const source = 'one\n// lf:own-begin\nown\n// lf:own-end\ntwo\n';
    const differs = (copy: Uint8Array, from = Buffer.from(source)): string =>
      compareCopy('a', from, 'b', copy, true)[0]?.message ?? '';
    expect(differs(Buffer.from(`\uFEFF${source}`))).toContain(
      String.raw`copy line 1 "\ufeffone"`,
    );
    expect(
      differs(Buffer.from([0xfe, 0x0a]), Buffer.from([0xff, 0x0a])),
    ).toContain(String.raw`source line 1 "\ufffd", copy line 1 "\ufffd"`);
    expect(differs(Buffer.from(source.replaceAll('\n', '\r\n')))).toContain(
      String.raw`copy line 1 "one\r"`,
    );
    expect(differs(Buffer.from(source.slice(0, -1)))).toContain(
      'source line 6 "", copy at its end',
    );
  });

  test('a source whose regions hold most of it is red', () => {
    const red = (source: string): string | undefined =>
      compareCopy('a', Buffer.from(source), 'b', Buffer.from('x\n'), true)[0]
        ?.message;
    expect(red('// lf:own-begin\nsafe\n// lf:own-end\n')).toContain(
      'hold 1 of 4 lines and all of its text',
    );
    expect(red('a\n// lf:own-begin\n1\n2\n3\n4\n5\n// lf:own-end\n')).toContain(
      'hold 5 of 9 lines',
    );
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
    expect(lines('// lf:own-begin\n// lf:own-begin\n// lf:own-end\n')).toEqual([
      2,
    ]);
    expect(lines('x\n# lf:own-end\n')).toEqual([2]);
    expect(lines('x\n/* lf:own-begin */\ny\n')).toEqual([2]);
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

  test('a file matched as its own copy fails', async () => {
    expect(
      await findings({ 'a/x.ts': KIT }, [pair('a/**/*.ts', 'a/**/*.[t]s')]),
    ).toEqual([
      {
        file: 'a/x.ts',
        message:
          'a/x.ts is matched by both the source a/**/*.ts and the copy a/**/*.[t]s: a file cannot be its own copy',
      },
    ]);
  });

  test('a path with a literal bracket is a path when both files exist', async () => {
    expect(
      await findings({ 'a/[id]/page.tsx': KIT, 'b/[id]/page.tsx': 'drift\n' }, [
        pair('a/[id]/page.tsx', 'b/[id]/page.tsx'),
      ]).then((found) => found.map((finding) => finding.file)),
    ).toEqual(['b/[id]/page.tsx']);
  });

  test('a symbolic link is red and never read', async () => {
    const made = await repo({ 'a/x.ts': KIT, 'outside.txt': 'secret line\n' });
    await mkdir(join(made.root, 'b'));
    await symlink(join(made.root, 'outside.txt'), join(made.root, 'b/x.ts'));
    const result = await checkCopies(
      made.root,
      [pair('a/x.ts', 'b/x.ts')],
      [...made.files, 'b/x.ts'],
    );
    expect(result.findings).toEqual([
      {
        file: 'b/x.ts',
        message:
          'b/x.ts is a symbolic link: copies compares regular files only',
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
    await writeFile(join(made.root, '.gitignore'), 'b/\n');
    const ignored = await checkCopies(made.root, [pair('a/**', 'b/**')]);
    expect(ignored.findings.map((finding) => finding.message)).toEqual([
      'b/x.ts is missing: it is the copy of a/x.ts (b/**)',
    ]);
  });
});
