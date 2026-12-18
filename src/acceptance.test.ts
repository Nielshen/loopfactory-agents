import { afterAll, describe, expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  acceptanceCommand,
  acceptanceMarkdown,
  parseAcceptanceArgs,
} from './acceptance.ts';
import { exec } from './check/shared.ts';

const SUITE = join(import.meta.dir, 'acceptance', 'suite.ts');
const base = realpathSync(
  mkdtempSync(join(tmpdir(), 'lf-test-acceptance-cli-')),
);
afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

function io(): {
  lines: string[];
  errors: string[];
  log: (line: string) => void;
  error: (line: string) => void;
} {
  const lines: string[] = [];
  const errors: string[] = [];
  return {
    lines,
    errors,
    log: (line) => lines.push(line),
    error: (line) => errors.push(line),
  };
}

/** A git repo with one suite whose second sentence fails, and an issues folder from its config. */
async function repo(name: string, draft: boolean): Promise<string> {
  const root = join(base, name);
  mkdirSync(join(root, 'acceptance'), { recursive: true });
  mkdirSync(join(root, 'drafts'), { recursive: true });
  writeFileSync(
    join(root, 'harness.config.ts'),
    "export default { issues: { dir: 'drafts' } };\n",
  );
  writeFileSync(
    join(root, 'acceptance', 'signin.spec.ts'),
    `import { acceptance } from ${JSON.stringify(SUITE)};
export const suite = acceptance('signin', [
  { title: '1. The visitor sees the form.', run: async (t) => { t.check(true, 'fine'); } },
  { title: '2. The visitor signs in.', run: async (t) => { t.check(false, 'the visitor should have been signed in\\nmore'); } },
]);
`,
  );
  if (draft)
    writeFileSync(join(root, 'drafts', 'signin.md'), '---\ntype: Issue\n---\n');
  const init = await exec(['git', 'init', '-q'], { cwd: root });
  if (init.code !== 0) throw new Error(init.stderr);
  return root;
}

describe('parseAcceptanceArgs', () => {
  test('reads slugs and options', () => {
    expect(
      parseAcceptanceArgs([
        'signin',
        '--only',
        '1,3,1',
        '--slow',
        '--record',
        '--review',
        '--pr',
        '12',
      ]),
    ).toEqual({
      slugs: ['signin'],
      only: [1, 3],
      slow: true,
      record: true,
      review: true,
      rebuild: false,
      pr: 12,
    });
  });

  test('refuses what it cannot run', () => {
    expect(() => parseAcceptanceArgs(['--review'])).toThrow(
      '--review needs --record',
    );
    expect(() => parseAcceptanceArgs(['--record', '--pr', '3'])).toThrow(
      '--pr needs --review',
    );
    expect(() => parseAcceptanceArgs(['--only', '0'])).toThrow('--only needs');
    expect(() => parseAcceptanceArgs(['--fast'])).toThrow(
      'unknown option --fast',
    );
    expect(() => parseAcceptanceArgs(['Not_A_Slug'])).toThrow(
      'not a suite slug',
    );
  });
});

describe('acceptanceMarkdown', () => {
  test('lists each sentence with its result, the round and the commit', () => {
    const results = [
      {
        slug: 'signin',
        title: '1. The visitor sees the form.',
        status: 'passed' as const,
      },
      {
        slug: 'signin',
        title: '2. The visitor signs in.',
        status: 'failed' as const,
        message: 'no\nmore',
      },
    ];
    expect(
      acceptanceMarkdown(
        results,
        {
          id: 'acceptance-pr-3-signin-abcdef0',
          url: 'http://127.0.0.1:3170/#/r/x/1',
        },
        'abcdef0123',
      ),
    ).toBe(
      [
        '`acceptance/signin.spec.ts`:',
        '',
        '- 1. The visitor sees the form. — passed',
        '- 2. The visitor signs in. — failed: no',
        '',
        "Video: review round `acceptance-pr-3-signin-abcdef0`, http://127.0.0.1:3170/#/r/x/1 (commit `abcdef0`); the clip lies on the reviewer's machine.",
      ].join('\n'),
    );
    expect(acceptanceMarkdown([])).toBe('No acceptance tests ran.');
    expect(acceptanceMarkdown([], undefined, 'abcdef0123')).toBe(
      'No acceptance tests ran.\n\nRecorded on commit `abcdef0`.',
    );
  });
});

describe('acceptanceCommand', () => {
  test('fails the run when a closed issue’s sentence fails', async () => {
    const out = io();
    const root = await repo('closed', false);
    expect(await acceptanceCommand([], out, root, process.env)).toBe(1);
    expect(out.lines).toContain(
      'signin › 2. The visitor signs in.: failed: the visitor should have been signed in',
    );
    expect(out.lines.join('\n')).toContain('`acceptance/signin.spec.ts`:');
  });

  test("passes while the issue's draft is open, with the sentence pending", async () => {
    const out = io();
    const root = await repo('open', true);
    expect(await acceptanceCommand([], out, root, process.env)).toBe(0);
    expect(out.lines).toContain(
      'signin › 2. The visitor signs in.: pending: the visitor should have been signed in',
    );
  });

  test('exits 2 on a usage error or an unknown suite', async () => {
    const out = io();
    const root = await repo('usage', false);
    expect(await acceptanceCommand(['--bogus'], out, root, process.env)).toBe(
      2,
    );
    expect(await acceptanceCommand(['nothing'], out, root, process.env)).toBe(
      2,
    );
    expect(out.errors.join('\n')).toContain(
      'no suite acceptance/nothing.spec.ts',
    );
  });
});
