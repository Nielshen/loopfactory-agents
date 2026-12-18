import { beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { planChanged } from './affected.ts';
import { exec } from './check/shared.ts';
import { readHarnessConfig } from './harness-config.ts';
import { harnessFacts, resolveHarnessTag } from './harness-facts.ts';
import { buildImportGraph } from './import-graph.ts';
import { kitPin } from './kit-template.ts';
import {
  addWorkspace,
  insertProject,
  newApp,
  parseNewAppArgs,
} from './new-app.ts';
import type { NewAppDeps } from './new-app.ts';
import { fixtureRepos } from './placement/test-repos.ts';
import { project, shape } from './shape.ts';
import { renderProject } from './stubs.ts';
import { RUST, SLOW } from './toolchains/test-rust-wasm.ts';

const HARNESS = join(import.meta.dir, '..');
/** A line only the fixture's kit template has. */
const TEMPLATE_LINE = '//! From the kit template.';
const CLI = join(HARNESS, 'src', 'cli.ts');
const APP_FLAGS = [
  '--summary',
  "Shows the shop's status.",
  '--domain',
  'shop',
  '--data',
  'public',
  '--owner',
  'octo',
];
/** Whether the browser case runs: Chromium launches here, or the environment demands it. */
const BROWSER =
  process.env.LOOPFACTORY_BROWSER === '1' ||
  (await import('playwright-core').then(({ chromium }) =>
    chromium.launch().then(
      async (browser) => {
        await browser.close();
        return true;
      },
      () => false,
    ),
  ));

let repos = '';
let base = '';
let env: Record<string, string | undefined> = {};
let made: Recorder = recorder([]);
let status = '';
/**
 * The harness commit the new apps pin: the commit of the installed harness's
 * release tag when it resolves (the `pins` rule of their `check` compares the
 * workflow pin with it), a made-up one before the harness has that tag.
 */
let harnessCommit = '';

beforeAll(async () => {
  const fixture = await fixtureRepos();
  ({ repos, base } = fixture);
  env = fixture.deps.env;
  harnessCommit =
    (await resolveHarnessTag(await harnessFacts(), env)) ?? 'f'.repeat(40);
  made = recorder([]);
  const code = await newApp(
    [
      'status',
      'bun-web',
      ...APP_FLAGS,
      '--own-repo',
      '--no-github',
      '--sha',
      harnessCommit,
    ],
    made.io,
    join(repos, 'shop'),
    made.deps,
  );
  if (code !== 0) throw new Error(`new-app failed: ${made.lines.join('\n')}`);
  status = join(repos, 'status');
}, 60_000);

describe('new-app, own repo', () => {
  test('one command yields a repo whose check is green, with the pieces of the plan', async () => {
    const files = await tracked(status);
    for (const piece of [
      'AGENTS.md',
      'harness.config.ts',
      '.github/workflows/check.yml',
      'renovate.json',
      '.claude/settings.json',
      'CODEOWNERS',
      '.github/pull_request_template.md',
      '.github/ISSUE_TEMPLATE/task.md',
      'oxlint.config.ts',
      'oxfmt.config.ts',
      'knip.config.ts',
      'tsconfig.json',
      'docs/index.md',
      'docs/decisions/0001-placement.md',
      'docs/specs/first.md',
      'acceptance/first.spec.ts',
      'src/server.ts',
    ])
      expect(files).toContain(piece);
    expect(files).not.toContain('lint-baseline.json');
    expect(await read(status, '.github/workflows/check.yml')).toMatch(
      new RegExp(
        `uses: [\\w-]+/loopfactory-agents/\\.github/workflows/check\\.yml@${harnessCommit} # v\\d+\\.\\d+\\.\\d+`,
      ),
    );
    expect(await read(status, 'renovate.json')).toMatch(
      /"github>[\w-]+\/loopfactory-agents\/\/renovate\/default#v\d+\.\d+\.\d+"/,
    );
    expect(await read(status, 'docs/specs/first.md')).toContain(
      '1. The app starts and shows its name.',
    );
    expect(await read(status, 'docs/decisions/0001-placement.md')).toContain(
      'Decision: own repo.',
    );
    expect(await git(status, 'branch', '--show-current')).toBe('feat/setup');
    expect(await git(status, 'log', '--format=%s', 'main')).toBe(
      'chore: start status',
    );

    const owned = made.lines.find((line) => line.includes('app-owned lines'));
    const count = Number(/: (\d+) in/.exec(owned ?? '')?.[1]);
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(200);

    const checked = await check(status);
    expect(checked.output).not.toContain('FAIL');
    expect(checked.code).toBe(0);
  }, 120_000);

  test.skipIf(!BROWSER)(
    'the first acceptance suite passes against the starter page',
    async () => {
      const run = await exec([process.execPath, CLI, 'acceptance'], {
        cwd: status,
        // Playwright finds its browsers under the real home.
        env: { ...env, HOME: process.env.HOME },
      });
      expect(`${run.stdout}${run.stderr}`).toContain(
        '1. The app starts and shows its name.',
      );
      expect(run.code).toBe(0);
    },
    120_000,
  );

  test('nothing is created before the answer; a never-host is never recommended', async () => {
    const asked = recorder(['']);
    const code = await newApp(
      [
        'notes-view',
        'bun-web',
        ...APP_FLAGS.slice(0, 4),
        '--data',
        'personal',
        '--owner',
        'octo',
        '--same-product',
        'notes-data',
        '--sha',
        harnessCommit,
      ],
      asked.io,
      join(repos, 'shop'),
      asked.deps,
    );
    expect(code).toBe(1);
    expect(asked.questions).toEqual(['Proceed? [confirm / own repo / stop] ']);
    expect(asked.lines).toContain('Recommendation: own repo');
    expect(asked.lines.find((line) => line.startsWith('notes-data'))).toMatch(
      /never a host .*excluded$/,
    );
    expect(asked.lines.at(-1)).toBe('new-app: stopped; nothing was created');
    expect(await readdir(repos)).not.toContain('notes-view');
    expect(asked.gh.every((call) => call[1] === 'view')).toBe(true);
  });

  test('asks before it creates the GitHub repo: no creates nothing, yes creates, pushes and applies the rulesets', async () => {
    const declined = recorder(['n']);
    expect(
      await newApp(
        [
          'declined',
          'bun-web',
          ...APP_FLAGS,
          '--own-repo',
          '--sha',
          harnessCommit,
        ],
        declined.io,
        join(repos, 'shop'),
        declined.deps,
      ),
    ).toBe(0);
    expect(declined.questions.at(-1)).toContain(
      'Create the private GitHub repo octo/declined',
    );
    expect(declined.gh.filter((call) => call[1] !== 'view')).toEqual([]);
    expect(declined.rulesets).toEqual([]);

    const accepted = recorder(['yes']);
    expect(
      await newApp(
        [
          'accepted',
          'bun-web',
          ...APP_FLAGS,
          '--own-repo',
          '--sha',
          harnessCommit,
        ],
        accepted.io,
        join(repos, 'shop'),
        accepted.deps,
      ),
    ).toBe(0);
    expect(
      accepted.gh
        .filter((call) => call[1] !== 'view')
        .map((call) => call.slice(0, 4)),
    ).toEqual([['repo', 'create', 'octo/accepted', '--private']]);
    expect(accepted.rulesets).toEqual(['octo/accepted']);
    const pushed = await exec(['git', 'branch', '--list'], {
      cwd: join(base, 'remotes', 'accepted.git'),
      env,
    });
    expect(pushed.stdout).toContain('feat/setup');
    expect(pushed.stdout).toContain('main');
  }, 60_000);
});

describe('new-app, a wasm app', () => {
  test.skipIf(!RUST)(
    'copies the kit template at its pin with kit.lock, and the repo passes check with both toolchains unedited',
    async () => {
      const wasm = recorder([]);
      const code = await newApp(
        [
          'greeter',
          'rust-wasm',
          ...APP_FLAGS,
          '--own-repo',
          '--no-github',
          '--sha',
          harnessCommit,
        ],
        wasm.io,
        join(repos, 'shop'),
        wasm.deps,
      );
      expect(wasm.lines.join('\n')).not.toContain('failed');
      expect(code).toBe(0);
      const root = join(repos, 'greeter');
      const pin = await kitPin('rust-wasm');
      expect(wasm.templates).toEqual([pin?.commit ?? '']);
      const kit = await read(root, 'crates/kit/src/lib.rs');
      expect(kit.startsWith(TEMPLATE_LINE)).toBe(true);
      expect(await read(root, 'Cargo.toml')).toContain('name = "greeter"');
      const lock: unknown = JSON.parse(await read(root, 'kit.lock'));
      expect(lock).toMatchObject({
        template: 'wasm-app',
        version: pin?.version,
        commit: pin?.commit,
        files: {
          'crates/kit/src/lib.rs': createHash('sha256')
            .update(kit)
            .digest('hex'),
        },
      });
      for (const piece of [
        'web/oxlint.config.ts',
        'web/tsconfig.json',
        'web/src/app/main.ts',
        'crates/domain/clippy.toml',
        'build.rs',
      ])
        expect(await tracked(root)).toContain(piece);
      // The fixture repos have no network: cargo and deny run offline.
      const rust = {
        CARGO_HOME: process.env.CARGO_HOME,
        RUSTUP_HOME: process.env.RUSTUP_HOME,
      };
      const checked = await check(root, rust, ['--offline']);
      expect(checked.output).not.toContain('FAIL');
      expect(checked.code).toBe(0);

      // The Bun gates run on web/: its layer map and its own tsconfig.
      await writeFile(
        join(root, 'web', 'src', 'text', 'catalogue.ts'),
        "import '../app/main.ts';\n\nexport const TEXT = { greeting: (name: string): string => name };\n",
      );
      await writeFile(
        join(root, 'web', 'src', 'app', 'main.ts'),
        "import { TEXT } from '../text/catalogue.ts';\n\nexport const TITLE: number = TEXT.greeting('x');\n",
      );
      const red = await check(root, rust, [
        '--offline',
        '--only',
        'lint,types',
      ]);
      expect(red.output).toContain('layer-imports');
      expect(red.output).toContain('FAIL  types:web');
      expect(red.code).toBe(1);
    },
    SLOW,
  );
});

describe('new-app --into', () => {
  test('refuses a host whose gate fails, unless overridden', async () => {
    const refused = recorder([]);
    expect(
      await newApp(
        ['notes-view', 'bun-web', ...APP_FLAGS, '--into', 'notes-data'],
        refused.io,
        join(repos, 'shop'),
        refused.deps,
      ),
    ).toBe(1);
    expect(refused.lines.at(-1)).toBe(
      'new-app: notes-data is not a host (excluded); pass --override <reason> to place it there anyway',
    );
    expect(await readdir(repos)).not.toContain('notes-data.worktrees');
  });

  test('a project in the host: check green, only the allowed repo files change, its diff runs only its tests', async () => {
    await git(status, 'branch', '-f', 'main', 'feat/setup');
    // The host's origin names its GitHub repo; pushes go to a local bare repo.
    const bare = join(base, 'remotes', 'status.git');
    await mkdir(bare, { recursive: true });
    await git(bare, 'init', '-q', '--bare');
    await git(
      status,
      'remote',
      'add',
      'origin',
      'https://github.com/octo/status.git',
    );
    await git(status, 'config', 'remote.origin.pushurl', bare);
    const into = recorder(['']);
    const code = await newApp(
      ['admin', 'bun-web', ...APP_FLAGS, '--into', 'status'],
      into.io,
      join(repos, 'shop'),
      into.deps,
    );
    expect(into.lines.join('\n')).not.toContain('failed');
    expect(code).toBe(0);
    const worktree = join(repos, 'status.worktrees', 'admin-new-app');
    expect(await git(worktree, 'branch', '--show-current')).toBe(
      'feat/admin-new-app',
    );

    const changed = (
      await git(worktree, 'diff', '--name-only', 'main...HEAD')
    ).split('\n');
    expect(changed.filter((path) => !path.startsWith('apps/admin/'))).toEqual([
      'CODEOWNERS',
      'harness.config.ts',
      'package.json',
    ]);
    // package.json changes only in its workspaces list. A real run's
    // `bun install` also records the new workspace in bun.lock.
    const before: unknown = JSON.parse(
      await git(worktree, 'show', 'main:package.json'),
    );
    const after: unknown = JSON.parse(await read(worktree, 'package.json'));
    expect(after).toEqual({
      ...(before as object),
      workspaces: ['apps/admin'],
    });
    expect(await read(worktree, 'CODEOWNERS')).toContain('/apps/admin/ @octo');
    expect(await read(worktree, 'harness.config.ts')).toContain(
      "project('admin', shape('bun-web'), { path: 'apps/admin' })",
    );
    expect(into.questions).toEqual([
      'Push feat/admin-new-app and open a draft PR in octo/status? [y/N] ',
    ]);
    expect(into.gh.filter((call) => call[1] !== 'view')).toEqual([]);
    expect(await git(bare, 'branch', '--list')).toBe('');

    const checked = await check(worktree);
    expect(checked.output).not.toContain('FAIL');
    expect(checked.code).toBe(0);

    await writeFile(
      join(worktree, 'apps/admin/src/title.ts'),
      "export const title = 'admin';\n",
    );
    await writeFile(
      join(worktree, 'apps/admin/src/title.test.ts'),
      "import { expect, test } from 'bun:test';\nimport { title } from './title.ts';\n\ntest('title', () => {\n  expect(title).toBe('admin');\n});\n",
    );
    const config = await readHarnessConfig(worktree);
    const plan = planChanged(
      {
        files: ['apps/admin/src/title.ts', 'apps/admin/src/title.test.ts'],
        deleted: [],
      },
      config.projects ?? [],
      await buildImportGraph(worktree),
    );
    expect(plan.projects.map((entry) => entry.name)).toEqual(['admin']);
    expect(plan.tests).toEqual(['apps/admin/src/title.test.ts']);
  }, 120_000);
});

describe('new-app --into, answered yes', () => {
  test('pushes the branch and opens a draft PR', async () => {
    const yes = recorder(['y']);
    const code = await newApp(
      ['billing', 'bun-web', ...APP_FLAGS, '--into', 'status'],
      yes.io,
      join(repos, 'shop'),
      yes.deps,
    );
    expect(code).toBe(0);
    const writes = yes.gh.filter((call) => call[1] !== 'view');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.slice(0, 10)).toEqual([
      'pr',
      'create',
      '--repo',
      'octo/status',
      '--head',
      'feat/billing-new-app',
      '--draft',
      '--title',
      'feat(billing): new bun-web project',
      '--body',
    ]);
    expect(
      await git(join(base, 'remotes', 'status.git'), 'branch', '--list'),
    ).toBe('feat/billing-new-app');
  }, 60_000);
});

describe('pieces', () => {
  test('an own repo is never written into a folder that is not empty', async () => {
    await mkdir(join(repos, 'taken'), { recursive: true });
    await writeFile(join(repos, 'taken', 'notes.txt'), 'mine\n');
    const taken = recorder([]);
    expect(
      await newApp(
        [
          'taken',
          'bun-web',
          ...APP_FLAGS,
          '--own-repo',
          '--no-github',
          '--sha',
          harnessCommit,
        ],
        taken.io,
        join(repos, 'shop'),
        taken.deps,
      ),
    ).toBe(1);
    expect(taken.lines.at(-1)).toContain('exists and is not empty');
    expect(await readdir(join(repos, 'taken'))).toEqual(['notes.txt']);
  });

  test('insertProject adds to the list and refuses a config without one', () => {
    const entry = project('admin', shape('bun-web'), { path: 'apps/admin' });
    expect(
      insertProject(
        "import { project, shape } from '@nielshen/loopfactory/shape';\nx({ projects: [project('a', shape('bun-web'))] });",
        entry,
      ),
    ).toBe(
      "import { project, shape } from '@nielshen/loopfactory/shape';\nx({ projects: [project('a', shape('bun-web')), project('admin', shape('bun-web'), { path: 'apps/admin' })] });",
    );
    expect(
      insertProject(
        "from '@nielshen/loopfactory/shape'; x({ projects: [] })",
        entry,
      ),
    ).toBe(
      "from '@nielshen/loopfactory/shape'; x({ projects: [ project('admin', shape('bun-web'), { path: 'apps/admin' })] })",
    );
    expect(insertProject('export default {};', entry)).toBeUndefined();
  });

  test('addWorkspace adds the path unless a folder entry covers it', () => {
    expect(JSON.parse(addWorkspace('{"name":"x"}', 'apps/admin'))).toEqual({
      name: 'x',
      workspaces: ['apps/admin'],
    });
    const covered = '{"workspaces":["apps/*"]}';
    expect(addWorkspace(covered, 'apps/admin')).toBe(covered);
  });

  test('arguments', () => {
    expect(parseNewAppArgs(['a', 'bun-web', ...APP_FLAGS])).toMatchObject({
      ownRepo: false,
      github: true,
    });
    expect(
      parseNewAppArgs(['a', 'bun-web', ...APP_FLAGS.slice(2)]),
    ).toBeUndefined();
    expect(
      parseNewAppArgs([
        'a',
        'bun-web',
        ...APP_FLAGS,
        '--into',
        'x',
        '--own-repo',
      ]),
    ).toBeUndefined();
    expect(
      parseNewAppArgs(['a', 'bun-web', ...APP_FLAGS, '--override', 'why']),
    ).toBeUndefined();
    expect(
      parseNewAppArgs(['a', 'bun-web', ...APP_FLAGS, '--sha', 'abc']),
    ).toBeUndefined();
    expect(parseNewAppArgs(['a', 'nope', ...APP_FLAGS])).toBeUndefined();
    expect(
      parseNewAppArgs([
        'a',
        'bun-web',
        ...APP_FLAGS.slice(0, 6),
        '--owner',
        'not an owner',
      ]),
    ).toBeUndefined();
  });
});

/** Stub dependencies that record every question, gh call and ruleset apply. */
function recorder(answers: readonly string[]): Recorder {
  const pending = [...answers];
  const record: Recorder = {
    lines: [],
    questions: [],
    gh: [],
    rulesets: [],
    templates: [],
    io: {
      log: (line) => record.lines.push(line),
      error: (line) => record.lines.push(line),
    },
    deps: {
      get env() {
        return env;
      },
      now: () => new Date('2026-12-03T12:00:00Z'),
      ask: (question) => {
        record.questions.push(question);
        return Promise.resolve(pending.shift() ?? '');
      },
      gh: async (args, cwd) => {
        record.gh.push([...args]);
        if (args[1] === 'view')
          return {
            code: 0,
            stdout: JSON.stringify({ visibility: 'PRIVATE' }),
            stderr: '',
          };
        if (args[0] === 'pr' && args[1] === 'create')
          return {
            code: 0,
            stdout: 'https://github.com/octo/status/pull/1',
            stderr: '',
          };
        if (args[0] === 'repo' && args[1] === 'create' && cwd !== undefined) {
          const remote = join(
            base,
            'remotes',
            `${args[2]?.split('/')[1] ?? 'x'}.git`,
          );
          await mkdir(remote, { recursive: true });
          await exec(['git', 'init', '-q', '--bare', remote], {
            cwd: remote,
            env,
          });
          await exec(['git', 'remote', 'add', 'origin', remote], { cwd, env });
          return { code: 0, stdout: '', stderr: '' };
        }
        return { code: 1, stdout: '', stderr: 'unexpected gh call' };
      },
      install: async (dir) => {
        await mkdir(join(dir, 'node_modules', '@types'), { recursive: true });
        await mkdir(join(dir, 'node_modules', '@nielshen'));
        await symlink(
          HARNESS,
          join(dir, 'node_modules', '@nielshen', 'loopfactory'),
        );
        await symlink(
          join(HARNESS, 'node_modules', '@types', 'bun'),
          join(dir, 'node_modules', '@types', 'bun'),
        );
        return { code: 0, stdout: '', stderr: '' };
      },
      resolveSha: () => Promise.resolve(harnessCommit),
      rulesets: (repo) => {
        record.rulesets.push(repo);
        return Promise.resolve(3);
      },
      kitTemplate: async (pin) => {
        record.templates.push(pin.commit);
        return { files: await kitTemplate(pin.name), executable: [] };
      },
    },
  };
  return record;
}

/**
 * The kit template of the fixture: the shape's own project under the
 * template's app name, with one line only the template has.
 */
async function kitTemplate(name: string): Promise<Map<string, string>> {
  const entry = project(name, shape('rust-wasm'));
  const files = await renderProject(
    {
      app: name,
      product: {
        summary: 'The kit template',
        domain: 'kit',
        dataBoundary: 'public',
        owner: 'octo',
      },
      projects: [entry],
      sha: '0'.repeat(40),
      harness: await harnessFacts(),
    },
    entry,
  );
  const kit = files.get('crates/kit/src/lib.rs') ?? '';
  files.set('crates/kit/src/lib.rs', `${TEMPLATE_LINE}\n${kit}`);
  return files;
}

async function check(
  root: string,
  extra: Record<string, string | undefined> = {},
  flags: readonly string[] = [],
): Promise<{ code: number; output: string }> {
  const result = await exec([process.execPath, CLI, 'check', ...flags], {
    cwd: root,
    env: { ...env, ...extra },
  });
  return { code: result.code, output: `${result.stdout}${result.stderr}` };
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await exec(['git', ...args], { cwd, env });
  if (result.code !== 0)
    throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

async function tracked(root: string): Promise<string[]> {
  return (await git(root, 'ls-files')).split('\n');
}

async function read(root: string, path: string): Promise<string> {
  return readFile(join(root, path), 'utf8');
}

interface Recorder {
  readonly lines: string[];
  readonly questions: string[];
  readonly gh: string[][];
  readonly rulesets: string[];
  /** The kit commits the template was copied at. */
  readonly templates: string[];
  readonly io: { log: (line: string) => void; error: (line: string) => void };
  readonly deps: NewAppDeps;
}
