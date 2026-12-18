import { afterAll, describe, expect, test } from 'bun:test';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { issues } from './issues.ts';
import {
  actionFor,
  issueSettings,
  parseFrontmatter,
  parseLabels,
} from './issues/drafts.ts';
import { capture } from './quality/test-repo.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

const INDEX = '# Issue drafts\n\n- [task](./task.md)\n';
const LABELS_CONFIG = `export default { issues: { labels: [
  { name: 'size: s', color: '0E8A16', description: 'Small' },
  { name: 'size: l', color: 'B60205' },
] } };\n`;

function draft(id: string): string {
  return `---\ntype: Issue\nid: ${id}\ntitle: feat: ${id}\nlabels: []\n---\n\nSee [guide](../guide.md).\n`;
}

function remote(
  id: string,
  state = 'closed',
  number = 1,
  author = { user: { login: 'maintainer' }, author_association: 'OWNER' },
): object {
  return { number, state, body: `<!-- sync-id: ${id} -->`, ...author };
}

/**
 * A folder with `files` and a stub `gh` alone on PATH that records its
 * arguments and stdin, answers the issue listing with `listed`, and never
 * reaches GitHub. `behavior` makes it fail, hang or go missing.
 */
async function fixture(
  files: Record<string, string>,
  listed: readonly object[] = [],
  behavior = 'ok',
): Promise<Fixture> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lf-test-issues-')));
  made.push(root);
  await mkdir(join(root, 'bin'));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  if (behavior !== 'missing') {
    const stub = join(root, 'bin/gh');
    await writeFile(
      stub,
      `#!${process.execPath}
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(root, 'calls'))}, JSON.stringify(args) + '\\n');
if (args.includes('--input')) appendFileSync(${JSON.stringify(join(root, 'payloads'))}, (await Bun.stdin.text()).trim() + '\\n');
const behavior = ${JSON.stringify(behavior)};
if (behavior === 'offline') { console.error('offline fixture'); process.exit(1); }
if (behavior === 'hang') await new Promise((done) => setTimeout(done, 60000));
if (args[0] === 'api' && args[1] === 'user') { console.log('sync-bot'); process.exit(0); }
if (args[0] === 'label') {
  if (behavior === 'label-failure') { console.error('label creation denied'); process.exit(1); }
  process.exit(0);
}
const path = args.find((arg) => arg.startsWith('repos/')) ?? '';
const pages = (items) => { const all = []; for (let i = 0; i < Math.max(items.length, 1); i += 100) all.push(items.slice(i, i + 100)); return all; };
// Without --paginate GitHub gives the first page only; --slurp wraps the pages in one array.
const answer = (items) => { const all = args.includes('--paginate') ? pages(items) : [pages(items)[0]]; console.log(JSON.stringify(args.includes('--slurp') ? all : all[0])); };
if (path.includes('/issues?')) answer(${JSON.stringify(listed)});
else if (path.includes('/milestones?')) answer([...Array.from({ length: 100 }, (_, i) => ({ number: 100 + i, title: 'filler ' + i })), { number: 3, title: 'Existing' }]);
else if (path === 'repos/example/app/milestones') console.log(JSON.stringify({ number: 4 }));
else if (path.startsWith('repos/example/app/issues')) console.log(JSON.stringify({ number: 42, state: 'open' }));
else { console.error('unexpected request: ' + args.join(' ')); process.exit(9); }
`,
    );
    await chmod(stub, 0o755);
  }
  const read = async (name: string): Promise<string[]> =>
    (await readFile(join(root, name), 'utf8').catch(() => ''))
      .split('\n')
      .filter((line) => line !== '');
  return {
    root,
    run: async (verb) => {
      const { io, out, err } = capture();
      const code = await issues([verb], io, root, {
        PATH: join(root, 'bin'),
        HOME: root,
        GITHUB_REPOSITORY: 'example/app',
      });
      return { code, output: [...out, ...err].join('\n') };
    },
    snapshot: async () => {
      const result: Record<string, string> = {};
      const entries = await readdir(join(root, 'docs'), {
        recursive: true,
        withFileTypes: true,
      }).catch(() => []);
      for (const entry of entries.filter((item) => item.isFile())) {
        const absolute = join(entry.parentPath, entry.name);
        result[absolute.slice(root.length + 1)] = await readFile(
          absolute,
          'utf8',
        );
      }
      return result;
    },
    calls: async () =>
      (await read('calls')).map((line) => JSON.parse(line) as string[]),
    payloads: async () =>
      (await read('payloads')).map((line) => JSON.parse(line) as unknown),
  };
}

const CLOSED = (id: string): string =>
  `warning: issue for docs/issues/${id}.md is closed; delete the draft in a PR`;
const UNPUBLISHED = (id: string): string =>
  `warning: docs/issues/${id}.md is not published yet (published on merge)`;

function expectReadOnly(calls: string[][]): void {
  for (const args of calls) {
    expect(args[0]).toBe('api');
    expect(args).not.toContain('--input');
    const method = args.indexOf('--method');
    expect(method === -1 ? 'GET' : args[method + 1]).toBe('GET');
  }
}

describe('issues check (advisory)', () => {
  test.each([
    ['a closed issue', [remote('task')], CLOSED('task')],
    ['a missing issue', [], UNPUBLISHED('task')],
    [
      'two matches',
      [remote('task'), remote('task', 'open', 2)],
      'warning: ambiguous remote state for task',
    ],
  ])(
    'warns about %s without changing files or GitHub',
    async (_, listed, warning) => {
      const f = await fixture(
        { 'docs/issues/task.md': draft('task'), 'docs/issues/index.md': INDEX },
        listed,
      );
      const before = await f.snapshot();
      const result = await f.run('check');
      expect(result.code).toBe(0);
      expect(result.output).toContain(warning);
      expect(await f.snapshot()).toEqual(before);
      expectReadOnly(await f.calls());
    },
  );

  test('stays silent about an open issue and ignores pull requests with the same marker', async () => {
    const f = await fixture({ 'docs/issues/task.md': draft('task') }, [
      { ...remote('task'), pull_request: {} },
      remote('task', 'open', 2),
    ]);
    const result = await f.run('check');
    expect(result.code).toBe(0);
    expect(result.output).not.toMatch(/warn/i);
  });

  test('reads only top-level drafts of the issue type, not subfolders or the index', async () => {
    const f = await fixture(
      {
        'docs/issues/index.md': INDEX,
        'docs/issues/note.md': '---\ntype: Note\n---\n',
        'docs/issues/backlog/later.md': draft('later'),
      },
      [remote('later')],
    );
    const result = await f.run('check');
    expect(result.code).toBe(0);
    expect(result.output).not.toMatch(/warn/i);
    expect(await f.calls()).toEqual([]);
  });

  test('reads every page of the issue listing', async () => {
    const many = Array.from({ length: 100 }, (_, index) =>
      remote(`other-${String(index)}`, 'open', index + 1),
    );
    const f = await fixture({ 'docs/issues/task.md': draft('task') }, [
      ...many,
      remote('task', 'closed', 101),
    ]);
    expect((await f.run('check')).output).toContain(CLOSED('task'));
  });

  test.each(['offline', 'missing'])(
    'is advisory when gh is %s',
    async (behavior) => {
      const f = await fixture(
        { 'docs/issues/task.md': draft('task') },
        [],
        behavior,
      );
      const result = await f.run('check');
      expect(result.code).toBe(0);
      expect(result.output).toMatch(
        /warning: GitHub lifecycle check unavailable/,
      );
    },
  );

  test('malformed metadata is a warning, read-only', async () => {
    const f = await fixture({
      'docs/issues/broken.md': '---\ntype: Issue\n---\n',
      'docs/issues/renamed.md': draft('other-name'),
    });
    const result = await f.run('check');
    expect(result.code).toBe(0);
    expect(result.output).toContain('warning: docs/issues/broken.md');
    expect(result.output).toContain('issue id must match the file name');
  });

  test('times out a hanging gh with a warning', async () => {
    const f = await fixture(
      { 'docs/issues/task.md': draft('task') },
      [],
      'hang',
    );
    const result = await f.run('check');
    expect(result.code).toBe(0);
    expect(result.output).toMatch(/warning/);
  }, 20_000);
});

describe('issues sync', () => {
  test('skips a draft whose issue is closed, names the fix and keeps syncing the others', async () => {
    const f = await fixture(
      {
        'docs/issues/done-task.md': draft('done-task'),
        'docs/issues/fresh.md': draft('fresh'),
        'docs/issues/index.md': INDEX,
      },
      [remote('done-task', 'closed', 7)],
    );
    const before = await f.snapshot();
    const result = await f.run('sync');
    expect(result.code).toBe(0);
    expect(result.output).toContain(
      'closed: done-task (delete docs/issues/done-task.md in a PR)',
    );
    expect(await f.payloads()).toEqual([
      {
        title: 'feat: fresh',
        body: 'See [guide](../guide.md).\n\n<!-- sync-id: fresh -->',
        milestone: null,
        labels: [],
      },
    ]);
    const writes = (await f.calls()).filter(
      (args) => args.includes('POST') || args.includes('PATCH'),
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain('repos/example/app/issues');
    expect(await f.snapshot()).toEqual(before);
  });

  test('ignores an issue that carries a sync-id but comes from an untrusted author', async () => {
    const foreign = remote('task', 'closed', 5, {
      user: { login: 'stranger' },
      author_association: 'NONE',
    });
    const f = await fixture({ 'docs/issues/task.md': draft('task') }, [
      foreign,
    ]);
    const result = await f.run('sync');
    expect(result.code).toBe(0);
    expect(result.output).toContain(
      'warning: issue #5 by stranger carries a sync-id, but its author is not trusted; ignored',
    );
    expect(result.output).toContain('created #42: feat: task');
    const trusted = await fixture(
      {
        'harness.config.ts':
          "export default { issues: { authors: ['stranger'] } };\n",
        'docs/issues/task.md': draft('task'),
      },
      [foreign],
    );
    expect((await trusted.run('sync')).output).toContain('closed: task');
    const bot = await fixture({ 'docs/issues/task.md': draft('task') }, [
      remote('task', 'open', 6, {
        user: { login: 'sync-bot' },
        author_association: 'NONE',
      }),
    ]);
    expect((await bot.run('sync')).output).toContain('updated #6: feat: task');
  });

  test('refuses a draft whose id is not its file name', async () => {
    const f = await fixture({ 'docs/issues/task.md': draft('other') });
    const result = await f.run('sync');
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      'the issue id other must match the file name',
    );
    expect(await f.payloads()).toEqual([]);
  });

  test('updates an open issue and reuses or creates milestones', async () => {
    const f = await fixture(
      {
        'docs/issues/task.md': draft('task').replace(
          'labels: []',
          "milestone: Existing\nlabels: [enhancement, 'size: s']",
        ),
        'docs/issues/next.md': draft('next').replace(
          'labels: []',
          'milestone: "New one"\nlabels: []',
        ),
      },
      [remote('task', 'open', 9)],
    );
    expect((await f.run('sync')).code).toBe(0);
    const calls = await f.calls();
    expect(
      calls.some(
        (args) =>
          args.includes('PATCH') && args.includes('repos/example/app/issues/9'),
      ),
    ).toBe(true);
    expect(await f.payloads()).toEqual([
      expect.objectContaining({ title: 'New one' }),
      expect.objectContaining({ title: 'feat: next', milestone: 4 }),
      expect.objectContaining({
        title: 'feat: task',
        milestone: 3,
        labels: ['enhancement', 'size: s'],
      }),
    ]);
  });

  test('creates the configured labels before any issue and stops when that fails', async () => {
    const files = {
      'harness.config.ts': LABELS_CONFIG,
      'docs/issues/task.md': draft('task'),
    };
    const ok = await fixture(files);
    expect((await ok.run('sync')).code).toBe(0);
    const calls = await ok.calls();
    const labels = calls.filter((args) => args[0] === 'label');
    expect(labels.map((args) => args[2])).toEqual(['size: s', 'size: l']);
    for (const args of labels) {
      expect(args).toContain('--force');
      expect(args[args.indexOf('--repo') + 1]).toBe('example/app');
    }
    expect(calls.findIndex((args) => args.includes('POST'))).toBeGreaterThan(1);

    const failing = await fixture(files, [], 'label-failure');
    const result = await failing.run('sync');
    expect(result.code).toBe(1);
    expect(result.output).toContain('label creation denied');
    expect(await failing.payloads()).toEqual([]);
  });

  test('skips files of another type before checking id and title, and writes no index', async () => {
    const f = await fixture({
      'docs/issues/note.md': '---\ntype: Note\n---\n',
      'docs/issues/plain.md': '# no frontmatter\n',
    });
    const result = await f.run('sync');
    expect(result.code).toBe(0);
    expect(result.output).toContain('2 skipped');
    expect(await f.payloads()).toEqual([]);
    expect(Object.keys(await f.snapshot()).toSorted()).toEqual([
      'docs/issues/note.md',
      'docs/issues/plain.md',
    ]);
  });

  test('reads the folder and type from the config', async () => {
    const f = await fixture({
      'harness.config.ts': `export default { issues: { dir: 'plans/open', type: 'Task' } };\n`,
      'plans/open/one.md': draft('one').replace('type: Issue', 'type: Task'),
      'docs/issues/two.md': draft('two'),
    });
    expect((await f.run('sync')).code).toBe(0);
    expect(await f.payloads()).toEqual([
      expect.objectContaining({ title: 'feat: one' }),
    ]);
  });

  test('a usage error exits 2 and calls nothing', async () => {
    const f = await fixture({ 'docs/issues/task.md': draft('task') });
    expect((await f.run('cleanup')).code).toBe(2);
    expect(await f.calls()).toEqual([]);
  });
});

describe('drafts', () => {
  const raw = [
    '---',
    'type: Issue',
    'id: budget-caps',
    'title: feat: budget caps (cost limit + loop detection)',
    'milestone: Harness',
    'labels: [enhancement, \'size: s\', "size: l"]',
    '---',
    '',
    '## Goal',
    '',
  ].join('\n');

  test('reads id, a title with a colon, milestone, quoted labels and the body', () => {
    const { fm, body } = parseFrontmatter(raw);
    expect(fm).toEqual({
      type: 'Issue',
      id: 'budget-caps',
      title: 'feat: budget caps (cost limit + loop detection)',
      milestone: 'Harness',
      labels: ['enhancement', 'size: s', 'size: l'],
    });
    expect(body).toBe('## Goal');
    expect(
      parseFrontmatter(raw.replace(/^title: .*$/m, "title: 'feat: quoted'")).fm
        .title,
    ).toBe('feat: quoted');
  });

  test('rejects missing frontmatter or a draft without id and title', () => {
    expect(() => parseFrontmatter('no frontmatter')).toThrow(
      /opening frontmatter/,
    );
    expect(() => parseFrontmatter('---\nid: x\n---\nbody')).toThrow(
      /id and title/,
    );
    expect(parseFrontmatter('---\ntype: Note\n---\n').fm.type).toBe('Note');
  });

  test('parses label lists and maps remote states to actions', () => {
    expect(parseLabels('[]')).toEqual([]);
    expect(parseLabels('[a, b]')).toEqual(['a', 'b']);
    expect(actionFor('closed')).toBe('closed');
    expect(actionFor('open')).toBe('update');
    expect(actionFor(undefined)).toBe('create');
  });

  test('checks the settings', () => {
    expect(issueSettings(undefined)).toEqual({
      dir: 'docs/issues',
      type: 'Issue',
      labels: [],
      authors: [],
    });
    expect(() => issueSettings({ dir: '/abs' })).toThrow(/inside the repo/);
    expect(() =>
      issueSettings({ labels: [{ name: 'x', color: 'red' }] }),
    ).toThrow(/hex color/);
  });
});

interface Fixture {
  readonly root: string;
  readonly run: (verb: string) => Promise<{ code: number; output: string }>;
  readonly snapshot: () => Promise<Record<string, string>>;
  readonly calls: () => Promise<string[][]>;
  readonly payloads: () => Promise<unknown[]>;
}
