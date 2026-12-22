/**
 * What the docs rule answers for each kind of link. The answers before are
 * recorded from the rule on `remark-validate-links` 13.1.0 and
 * `unified-engine` 12.0.1, which this one replaced; it never read another
 * file's headings.
 */
import { describe, expect, test } from 'bun:test';
import { chmod, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import { checkDocs } from './docs.ts';

const FRONT = '---\ntype: note\n---\n\n';
/** Lines of `docs/a.md` before a case's own text. */
const LINES_BEFORE = 6;
const B_HEADINGS = [
  '# Über `code` & more: "it\'s" 1.2',
  '## Same',
  '## Same',
  '### Same 1',
  '## With [a link](a.md) and ![alt text](../pic.png)',
  '## snake_case -- and *stars*',
  '## 日本語 🎉 done',
  '## <b>Html</b> inside',
  'Setext heading\n===',
  '```\n# not a heading\n```',
  '<a id="html-anchor"></a>',
  '<h2 id="raw">Raw</h2>',
];

/** `[title, Markdown of docs/a.md, answers]`: `<line>: <finding>`, the same before and now. */
const SAME: readonly Same[] = [
  ['a file beside it', '[x](b.md)', []],
  ['a leading ./', '[x](./b.md)', []],
  ['a missing file', '[x](gone.md)', ['1: Cannot find file `gone.md`']],
  ['a near miss of a file name', '[x](bb.md)', ['1: Cannot find file `bb.md`']],
  ['a file above docs/', '[x](../README.md)', []],
  [
    'a missing file above docs/',
    '[x](../GONE.md)',
    ['1: Cannot find file `../GONE.md`'],
  ],
  ['a directory', '[x](sub/)', []],
  ['a directory without the slash', '[x](sub)', []],
  ['a missing directory', '[x](nosub/)', ['1: Cannot find file `nosub`']],
  ['a file with a trailing slash', '[x](b.md/)', []],
  ['a file that is not Markdown', '[x](../src/x.ts)', []],
  [
    'a missing file that is not Markdown',
    '[x](../src/y.ts)',
    ['1: Cannot find file `../src/y.ts`'],
  ],
  ['an empty link', '[x]()', []],
  ['only #', '[x](#)', []],
  ['a query', '[x](b.md?plain=1)', []],
  [
    'a missing file with a query',
    '[x](gone.md?plain=1)',
    ['1: Cannot find file `gone.md`'],
  ],
  ['a query and an anchor', '[x](b.md?plain=1#same)', []],
  ['only a query', '[x](?a=1)', []],
  ['an encoded space', '[x](with%20space.md)', []],
  ['a space in angle brackets', '[x](<with space.md>)', []],
  ['an encoded slash', '[x](sub%2Findex.md)', []],
  ['a link title', '[x](b.md "t")', []],
  ['a heading of its own', '## Here\n\n[x](#here)', []],
  [
    'a missing heading of its own',
    '[x](#here)',
    ['1: Cannot find heading for `#here`'],
  ],
  [
    'a near miss of its own heading',
    '## Installation\n\n[x](#instalation)',
    ['3: Cannot find heading for `#instalation`; did you mean `installation`'],
  ],
  ['an anchor in capitals', '## Here\n\n[x](#Here)', []],
  [
    'letters, code and punctuation in a heading',
    '[x](b.md#über-code--more-its-12)',
    [],
  ],
  ['an encoded anchor', '[x](b.md#%C3%BCber-code--more-its-12)', []],
  ['a repeated heading, first', '[x](b.md#same)', []],
  ['a repeated heading, second', '[x](b.md#same-1)', []],
  ['a heading that equals the slug of a repeat', '[x](b.md#same-1-1)', []],
  ['a heading with a link and an image', '[x](b.md#with-a-link-and-)', []],
  [
    'underscores and emphasis in a heading',
    '[x](b.md#snake_case----and-stars)',
    [],
  ],
  ['CJK letters and an emoji in a heading', '[x](b.md#日本語--done)', []],
  ['HTML in a heading', '[x](b.md#html-inside)', []],
  ['an underlined heading', '[x](b.md#setext-heading)', []],
  ['an HTML id in another file', '[x](b.md#html-anchor)', []],
  ['an HTML heading with an id', '[x](b.md#raw)', []],
  [
    'an anchor of a missing file',
    '[x](gone.md#same)',
    ['1: Cannot find file `gone.md`'],
  ],
  ['a line of a source file', '[x](../src/x.ts#L2)', []],
  [
    'a comment of a file that is not Markdown',
    '[x](../src/x.yaml#a-comment)',
    [],
  ],
  ['the text of a source file is no Markdown', '[x](../src/x.ts#one)', []],
  ['an anchor of a directory', '[x](sub/#sub)', []],
  ['an anchor of a directory with a README', '[x](../src/#source)', []],
  ['a missing anchor of a directory with a README', '[x](../src/#gone)', []],
  ['an anchor of an image file', '[x](../pic.png#a)', []],
  ['an image', '![x](../pic.png)', []],
  [
    'a missing image',
    '![x](../gone.png)',
    ['1: Cannot find file `../gone.png`'],
  ],
  ['an image with an anchor', '![x](../pic.png#gone)', []],
  [
    'an image inside a link',
    '[![x](../gone.png)](gone.md)',
    ['1: Cannot find file `gone.md`', '1: Cannot find file `../gone.png`'],
  ],
  ['a reference', '[x][r]\n\n[r]: b.md', []],
  [
    'a reference to a missing file',
    '[x][r]\n\n[r]: gone.md',
    ['3: Cannot find file `gone.md`'],
  ],
  [
    'two references, one definition',
    '[x][r] [y][r]\n\n[r]: gone.md#x',
    ['3: Cannot find file `gone.md`'],
  ],
  ['an unused definition', '[r]: gone.md', ['1: Cannot find file `gone.md`']],
  ['a reference without a definition', '[x][nope]', []],
  [
    'a footnote',
    'a[^1]\n\n[^1]: see [x](gone.md)',
    ['3: Cannot find file `gone.md`'],
  ],
  [
    'a table',
    '| a | b |\n|---|---|\n| [x](gone.md) | [y](b.md) |',
    ['3: Cannot find file `gone.md`'],
  ],
  ['an HTML link', '<a href="gone.md">x</a>', []],
  ['an HTML image', '<img src="gone.png">', []],
  [
    'Markdown inside an HTML block',
    '<div>\n\n[x](gone.md)\n\n</div>',
    ['3: Cannot find file `gone.md`'],
  ],
  ['a code block', '```md\n[x](gone.md)\n```', []],
  ['an indented code block', 'a\n\n    [x](gone.md)', []],
  ['inline code', '`[x](gone.md)`', []],
  ['an HTML comment', '<!-- [x](gone.md) -->', []],
  ['an escaped bracket', '\\[x](gone.md)', []],
  ['a list', '- [x](gone.md)', ['1: Cannot find file `gone.md`']],
  ['a quote', '> [x](gone.md)', ['1: Cannot find file `gone.md`']],
  [
    'two links on a line',
    '[x](gone.md) [y](gone.md)',
    ['1: Cannot find file `gone.md`', '1: Cannot find file `gone.md`'],
  ],
  ['a remote link', '[x](https://example.com/gone.md)', []],
  ['a remote autolink', '<https://example.com/gone>', []],
  [
    'a link that starts with //',
    '[x](//example.com/gone.md)',
    [
      '1: link //example.com/gone.md starts with /: links between docs are relative',
    ],
  ],
  ['a mail address', '[x](mailto:me@example.com)', []],
  ['another scheme', '[x](vscode:gone)', []],
  [
    'a link that starts with /',
    '[x](/docs/b.md)',
    ['1: link /docs/b.md starts with /: links between docs are relative'],
  ],
  ['a file outside the repo', '[x](../../outside.md)', []],
  [
    'a missing file outside the repo',
    '[x](../../outside-gone.md)',
    ['1: Cannot find file `../../outside-gone.md`'],
  ],
  [
    'a heading of the README, whose own links are not checked',
    '[x](../README.md#readme)',
    [],
  ],
  ['a symbolic link', '[x](link.md)', []],
  ['an anchor of a directory named like a file', '[x](../dir.md#x)', []],
  [
    'a missing file after an anchor of such a directory',
    '[x](../dir.md#x) [y](gone.md)',
    ['1: Cannot find file `gone.md`'],
  ],
  ...(
    [
      ['the name of a tag other than <a>', '<input name="zz">'],
      ['an id in the text of an attribute', '<a title="the id=zz">y</a>'],
      ['an id in quotes in an attribute', `<a title='the id="zz"'>y</a>`],
      ['an attribute that ends in id', '<a data-id="zz">y</a>'],
      ['an id in a script', `<script>\nconst x = '<a id="zz">';\n</script>`],
      ['an id in a style', '<style>\n/* <a id="zz"> */\n</style>'],
      ['an id in a closing tag', '<b>y</b id="zz">'],
    ] as const
  ).map(([title, html]): Same => [
    title,
    `[x](#zz)\n\n${html}`,
    ['1: Cannot find heading for `#zz`'],
  ]),
  ['a broken symbolic link', '[x](broken)', ['1: Cannot find file `broken`']],
  [
    'an HTML id inside a comment',
    '<!-- <a id="spot"></a> -->\n\n[x](#spot)',
    ['3: Cannot find heading for `#spot`'],
  ],
  [
    'repeated headings of its own',
    '## Twice\n\n## Twice\n\n[x](#twice-1) [y](#twice-2)',
    ['5: Cannot find heading for `#twice-2`; did you mean `twice-1`'],
  ],
];

/** `[title, Markdown, answers before, answers now]`. */
const CHANGED: readonly Changed[] = [
  [
    'a query and a missing anchor',
    '[x](b.md?plain=1#gone)',
    [],
    ['1: Cannot find heading for `#gone` in `b.md`'],
  ],
  [
    'a malformed escape',
    '[x](%E0%A4%A.md)',
    ['-: Cannot process file'],
    ['1: Cannot decode the link `%E0%A4%A.md`'],
  ],
  [
    'a missing file after a malformed escape',
    '[x](%E0%A4%A.md) [y](gone.md)',
    ['-: Cannot process file'],
    [
      '1: Cannot decode the link `%E0%A4%A.md`',
      '1: Cannot find file `gone.md`',
    ],
  ],
  [
    'a repeat that is not there',
    '[x](b.md#same-2)',
    [],
    ['1: Cannot find heading for `#same-2` in `b.md`; did you mean `same-1`'],
  ],
  [
    'the image alt of a heading',
    '[x](b.md#with-a-link-and-alt-text)',
    [],
    ['1: Cannot find heading for `#with-a-link-and-alt-text` in `b.md`'],
  ],
  [
    'a heading inside a code block',
    '[x](b.md#not-a-heading)',
    [],
    ['1: Cannot find heading for `#not-a-heading` in `b.md`'],
  ],
  [
    'a missing heading of another file',
    '[x](b.md#gone)',
    [],
    ['1: Cannot find heading for `#gone` in `b.md`'],
  ],
  [
    'a missing heading outside the repo',
    '[x](../../outside.md#gone)',
    [],
    ['1: Cannot find heading for `#gone` in `../../outside.md`'],
  ],
  [
    'a file name in another case',
    '[x](B.md)',
    [],
    ['1: Cannot find file `B.md`'],
  ],
  [
    'a directory name in another case',
    '[x](Sub/index.md)',
    [],
    ['1: Cannot find file `Sub/index.md`'],
  ],
  [
    'an anchor of a file name in another case',
    '[x](B.md#same)',
    [],
    ['1: Cannot find file `B.md`'],
  ],
  [
    'a missing heading of the README',
    '[x](../README.md#gone)',
    [],
    ['1: Cannot find heading for `#gone` in `../README.md`'],
  ],
  [
    'a near miss of a heading in another file',
    '[x](b.md#setext-headin)',
    [],
    [
      '1: Cannot find heading for `#setext-headin` in `b.md`; did you mean `setext-heading`',
    ],
  ],
  [
    'an HTML id of its own',
    '<a id="spot"></a>\n\n[x](#spot)',
    ['3: Cannot find heading for `#spot`'],
    [],
  ],
  ...(
    [
      ['in single quotes', "<a id='zz'></a>"],
      ['without quotes', '<a id=zz></a>'],
      ['in capitals', '<A ID="ZZ"></A>'],
      ['after a > in another attribute', '<a title="a > b" id="zz"></a>'],
      ['on a line of its own', '<a\n  id = "zz"></a>'],
      ['of a tag that closes itself', '<br id="zz"/>'],
      ['of a script', '<script id="zz">\nlet x;\n</script>'],
      ['after a script', '<script>\nlet x;\n</script><b id="zz"></b>'],
      ['as the name of an <a>', '<a name="zz"></a>'],
    ] as const
  ).map(([title, html]): Changed => [
    `an HTML id ${title}`,
    `[x](#zz)\n\n${html}`,
    ['1: Cannot find heading for `#zz`'],
    [],
  ]),
  [
    'a symbolic link in another case',
    '[x](Link.md)',
    [],
    ['1: Cannot find file `Link.md`'],
  ],
  [
    'an encoded anchor of its own',
    '## Über\n\n[x](#%C3%BCber)',
    ['3: Cannot find heading for `#%c3%bcber`'],
    [],
  ],
  ['a NUL byte', '[x](a%00.md)', [], ['1: Cannot find file `a\u0000.md`']],
];

async function answers(markdown: string): Promise<string[]> {
  const parent = await testTempDir('docs-links-');
  const root = join(parent, 'repo');
  await mkdir(join(root, 'docs'), { recursive: true });
  const files: Record<string, string> = {
    'docs/index.md':
      '- [a](a.md)\n- [b](b.md)\n- [s](sub/)\n- [w](<with space.md>)\n- [l](link.md)\n',
    'docs/a.md': `${FRONT}# A\n\n${markdown}\n`,
    'docs/b.md': `${FRONT}${B_HEADINGS.join('\n\n')}\n`,
    'docs/with space.md': `${FRONT}# Space\n`,
    'docs/sub/index.md': '# Sub\n',
    'README.md': '# Readme\n\n[dead](dead.md) [deep](NEXT.md#next)\n',
    'NEXT.md': '# Next\n\n[deader](deader.md)\n',
    'src/README.md': '# Source\n',
    'src/x.ts': '// one\nconst x = "[a](zzz.md)";\n',
    'src/x.yaml': '# a comment\n',
    'pic.png': 'png',
    'dir.md/file.txt': '',
    '../outside.md': '# Out\n',
  };
  for (const [path, text] of Object.entries(files))
    await Bun.write(join(root, path), text);
  await symlink('b.md', join(root, 'docs/link.md'));
  await symlink('nowhere', join(root, 'docs/broken'));
  const { findings } = await checkDocs(root);
  // The rule's name goes, and the spelling on disk, which only a disk that
  // ignores case can tell.
  return findings.map(({ file, line, message }) => {
    const place = file === 'docs/a.md' ? '' : `${file ?? ''}:`;
    const at =
      line === undefined ? '-' : line - (place === '' ? LINES_BEFORE : 0);
    return `${place}${at}: ${message.replace(/^\S+ /, '').replace(/: on disk .*/, '')}`;
  });
}

describe('the answer to a link stays', () => {
  for (const [title, markdown, expected] of SAME)
    test(title, async () => {
      expect(await answers(markdown)).toEqual([...expected]);
    });
});

describe('the answer to a link is better', () => {
  for (const [title, markdown, before, now] of CHANGED)
    test(title, async () => {
      expect(now).not.toEqual(before);
      expect(await answers(markdown)).toEqual([...now]);
    });
});

test('checks hidden files, and not node_modules or other file types', async () => {
  const root = await testTempDir('docs-files-');
  for (const path of ['.a.md', '.b/c.md', 'node_modules/n.md', 'notes.txt'])
    await Bun.write(join(root, 'docs', path), '[x](gone.md)\n');
  const { findings } = await checkDocs(root);
  const dead = findings.filter(({ message }) => message.includes('gone.md'));
  expect(dead.map(({ file }) => file)).toEqual(['docs/.a.md', 'docs/.b/c.md']);
});

test('a link to a file that cannot be read is one finding, and the others stay', async () => {
  const root = await testTempDir('docs-unreadable-');
  await Bun.write(join(root, 'locked.md'), '# Locked\n');
  await chmod(join(root, 'locked.md'), 0);
  await Bun.write(
    join(root, 'docs/index.md'),
    '[x](../locked.md#locked)\n[y](gone.md)\n',
  );
  const { findings } = await checkDocs(root);
  expect(findings.map(({ line }) => line)).toEqual([1, 2]);
  expect(findings[0]?.message).toContain(
    'Cannot check the link `../locked.md#locked`: EACCES',
  );
  expect(findings[1]?.message).toContain('Cannot find file `gone.md`');
});

test('a symbolic link counts by its own name, not by the one it leads to', async () => {
  const root = await testTempDir('docs-symlink-');
  await Bun.write(join(root, 'CHANGELOG.md'), '# Changes\n');
  // Where the disk ignores case the name is taken, and the link is a wrong one.
  const made = await symlink('CHANGELOG.md', join(root, 'changelog.md')).then(
    () => true,
    () => false,
  );
  await Bun.write(
    join(root, 'docs/index.md'),
    '[x](../changelog.md#changes)\n',
  );
  const { findings } = await checkDocs(root);
  expect(findings).toHaveLength(made ? 0 : 1);
});

/** Title, Markdown of docs/a.md, and the answers. */
type Same = readonly [string, string, readonly string[]];
/** Title, Markdown of docs/a.md, the answers before, and now. */
type Changed = readonly [string, string, readonly string[], readonly string[]];
