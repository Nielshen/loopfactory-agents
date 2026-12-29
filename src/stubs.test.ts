import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { checkPins } from './check/pins.ts';
import { exec } from './check/shared.ts';
import { checkStubs } from './check/stubs.ts';
import { checkWorkflows } from './check/workflows.ts';
import { harnessFacts } from './harness-facts.ts';
import { testTempDir } from './machine/test-temp.ts';
import { project, shape } from './shape.ts';
import {
  firstDifference,
  parseStubsArgs,
  render,
  renderProject,
  renderRepo,
  stubs,
  tsString,
  withAcceptancePackage,
  withAppBlockOf,
} from './stubs.ts';
import type { StubInput } from './stubs.ts';

const SHA = 'a'.repeat(40);

async function input(): Promise<StubInput> {
  return {
    app: 'status',
    product: {
      summary: 'Shows the status of the shop.',
      domain: 'shop',
      dataBoundary: 'public',
      owner: 'octo',
    },
    projects: [project('status', shape('bun-web'))],
    sha: SHA,
    harness: await harnessFacts(),
  };
}

/** A product repo rendered from the shape, with the harness installed as a link. */
async function productRepo(): Promise<string> {
  const root = await testTempDir('stubs-');
  for (const [path, content] of await renderRepo(await input())) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  await mkdir(join(root, 'node_modules', '@nielshen'), { recursive: true });
  await symlink(
    join(import.meta.dir, '..'),
    join(root, 'node_modules', '@nielshen', 'loopfactory'),
  );
  return root;
}

/** The one entry of a list; fails the test when there are more or fewer. */
function only(list: readonly string[]): string {
  expect(list).toHaveLength(1);
  return list[0] ?? '';
}

function collect(): {
  lines: string[];
  io: { log: (line: string) => void; error: (line: string) => void };
} {
  const lines: string[] = [];
  return {
    lines,
    io: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
  };
}

describe('render', () => {
  test('fills placeholders, drops a line that is only an empty one, refuses unknown ones', () => {
    expect(render('a {{x}}\n{{y}}\nb ${{ z }}', { x: '1', y: '' })).toBe(
      'a 1\nb ${{ z }}',
    );
    expect(() => render('{{nope}}', {}, 'base/x')).toThrow(
      'base/x: unknown placeholder {{nope}}',
    );
  });

  test('only web acceptance adds playwright-core, and an entry of the repo stays', async () => {
    const harness = await harnessFacts();
    const web = [project('site', shape('bun-web'), { path: 'apps/site' })];
    const rust = [project('api', shape('rust-native'))];
    const bare = '{"name":"host"}';
    expect(withAcceptancePackage(bare, rust, harness)).toBe(bare);
    expect(JSON.parse(withAcceptancePackage(bare, web, harness))).toEqual({
      name: 'host',
      devDependencies: { 'playwright-core': harness.playwrightVersion },
    });
    const own = '{"dependencies":{"playwright-core":"1.0.0"}}';
    expect(withAcceptancePackage(own, web, harness)).toBe(own);
  });

  test('a new repo gets the base, the repo pieces and the project pieces', async () => {
    const files = await renderRepo(await input());
    expect([...files.keys()].toSorted()).toEqual([
      '.claude/settings.json',
      '.github/ISSUE_TEMPLATE/task.md',
      '.github/pull_request_template.md',
      '.github/workflows/check.yml',
      '.gitignore',
      'AGENTS.md',
      'CODEOWNERS',
      'acceptance/first.spec.ts',
      'bunfig.toml',
      'docs/decisions/index.md',
      'docs/index.md',
      'docs/specs/first.md',
      'docs/specs/index.md',
      'harness.config.ts',
      'knip.config.ts',
      'oxfmt.config.ts',
      'oxlint.config.ts',
      'package.json',
      'renovate.json',
      'src/index.html',
      'src/main.ts',
      'src/server.ts',
      'tsconfig.json',
    ]);
    const { version, repo, playwrightVersion } = await harnessFacts();
    expect(JSON.parse(files.get('package.json') ?? '')).toMatchObject({
      name: 'status',
      scripts: { check: 'loopfactory check', dev: 'bun src/server.ts' },
      devDependencies: {
        '@nielshen/loopfactory': version,
        'playwright-core': playwrightVersion,
      },
    });
    expect(files.get('bunfig.toml')).toContain(
      '[install.scopes]\n"@nielshen" = { url = "https://npm.pkg.github.com", token = "$NPM_TOKEN" }\n',
    );
    expect(files.get('.github/workflows/check.yml')).toContain(
      '      contents: read\n      packages: read\n',
    );
    expect(files.get('harness.config.ts')).toContain(
      "from '@nielshen/loopfactory/shape'",
    );
    expect(files.get('.github/workflows/check.yml')).toContain(
      `uses: ${repo}/.github/workflows/check.yml@${SHA} # v${version}`,
    );
    expect(files.get('CODEOWNERS')).not.toContain('{{');
  });
});

describe('a project at a path', () => {
  test('gets only its project pieces, under its path', async () => {
    const files = await renderProject(
      await input(),
      project('admin', shape('bun-web'), { path: 'apps/admin' }),
    );
    expect([...files.keys()].toSorted()).toEqual([
      'apps/admin/package.json',
      'apps/admin/src/index.html',
      'apps/admin/src/main.ts',
      'apps/admin/src/server.ts',
      'apps/admin/tsconfig.json',
    ]);
    expect(files.get('apps/admin/src/index.html')).toContain('<h1>admin</h1>');
  });
});

describe('tsString', () => {
  test('uses the formatter quotes and escapes', () => {
    expect(tsString('plain')).toBe("'plain'");
    expect(tsString("the shop's")).toBe('"the shop\'s"');
    expect(tsString('a\nb\u2028')).toBe("'a\\nb\\u2028'");
    expect(tsString('a \\ b')).toBe("'a \\\\ b'");
  });
});

describe('app blocks', () => {
  const generated =
    'head\n# loopfactory:app-start\n# loopfactory:app-end\ntail';

  test('only lines outside the block count', () => {
    expect(
      firstDifference(
        generated,
        'head\n# loopfactory:app-start\nmine\n# loopfactory:app-end\ntail',
      ),
    ).toBeUndefined();
    expect(
      firstDifference(
        generated,
        'head!\n# loopfactory:app-start\n# loopfactory:app-end\ntail',
      ),
    ).toBe(1);
    expect(firstDifference(generated, 'head\ntail')).toBe(2);
  });

  test('a rewrite keeps the product’s block', () => {
    expect(
      withAppBlockOf(
        'new\n# loopfactory:app-start\n# loopfactory:app-end\n',
        'old\n# loopfactory:app-start\nmine\n# loopfactory:app-end\n',
      ),
    ).toBe('new\n# loopfactory:app-start\nmine\n# loopfactory:app-end\n');
    expect(withAppBlockOf(generated, 'no block')).toBe(generated);
  });
});

describe('stubs and the stubs rule', () => {
  test('a fresh product is in sync; an edit outside the app block is red until --write', async () => {
    const root = await productRepo();
    expect((await checkStubs(root)).findings).toEqual([]);

    const owners = join(root, 'CODEOWNERS');
    const original = await readFile(owners, 'utf8');
    await writeFile(
      owners,
      original
        .replace('* @octo', '* @someone-else')
        .replace(
          '# loopfactory:app-start\n',
          '# loopfactory:app-start\n/docs/ @docs-team\n',
        ),
    );
    const red = await checkStubs(root);
    expect(only(red.findings.map((finding) => finding.message))).toContain(
      'CODEOWNERS:3: differs',
    );
    const { io, lines } = collect();
    expect(await stubs([], io, root)).toBe(1);
    expect(only(lines)).toContain('CODEOWNERS:3');

    expect(await stubs(['--write'], collect().io, root)).toBe(0);
    const written = await readFile(owners, 'utf8');
    expect(written).toContain('* @octo');
    expect(written).toContain('/docs/ @docs-team');
    expect((await checkStubs(root)).findings).toEqual([]);
  });

  test('--write --sha moves the CI stub; a deleted generated file is red', async () => {
    const root = await productRepo();
    const other = 'b'.repeat(40);
    expect(await stubs(['--write', '--sha', other], collect().io, root)).toBe(
      0,
    );
    expect(
      await readFile(join(root, '.github/workflows/check.yml'), 'utf8'),
    ).toContain(`@${other} #`);
    await rm(join(root, '.github/pull_request_template.md'));
    expect(
      only((await checkStubs(root)).findings.map((finding) => finding.message)),
    ).toContain('.github/pull_request_template.md: missing');
  });

  test('a product pinned to a commit before the first tag passes pins and stubs together', async () => {
    const root = await productRepo();
    const { repo } = await harnessFacts();
    const commit = 'c'.repeat(40);
    const edit = async (
      path: string,
      change: (text: string) => string,
    ): Promise<void> => {
      const file = join(root, path);
      await writeFile(file, change(await readFile(file, 'utf8')));
    };
    await edit('package.json', (text) =>
      text.replace(
        /"@nielshen\/loopfactory": "\d+\.\d+\.\d+"/,
        `"@nielshen/loopfactory": "github:${repo}#${commit}"`,
      ),
    );
    await edit('renovate.json', (text) =>
      text.replace(/#v\d+\.\d+\.\d+/, `#${commit}`),
    );
    await edit('.claude/settings.json', (text) =>
      text.replace(/"ref": "v\d+\.\d+\.\d+"/, `"sha": "${commit}"`),
    );
    expect(await stubs(['--write', '--sha', commit], collect().io, root)).toBe(
      0,
    );
    const stub = await readFile(
      join(root, '.github/workflows/check.yml'),
      'utf8',
    );
    expect(stub).toContain(
      `uses: ${repo}/.github/workflows/check.yml@${commit}\n`,
    );
    expect((await checkStubs(root)).findings).toEqual([]);
    const pins = await checkPins(root, {
      resolveTag: () => Promise.resolve(undefined),
    });
    expect(pins.findings).toEqual([]);
    expect(only([...pins.notices])).toContain('a release is preferred');
  });

  test('--forgejo writes the CI stub of Forgejo, which then is the one to keep', async () => {
    const root = await productRepo();
    const stub = join(root, '.forgejo/workflows/check.yml');
    const drift = async (): Promise<string[]> =>
      (await checkStubs(root)).findings.map((finding) => finding.message);
    expect(await Bun.file(stub).exists()).toBe(false);
    const { io, lines } = collect();
    expect(await stubs(['--write', '--forgejo'], io, root)).toBe(0);
    expect(lines.at(-1)).toContain('delete it unless the product is on GitHub');
    expect(await drift()).toEqual([]);

    // Both are kept while both are there; with Forgejo's alone no commit is named.
    const text = await readFile(stub, 'utf8');
    await writeFile(
      stub,
      text.replace('          bun run check', '          true'),
    );
    expect(only(await drift())).toStartWith('.forgejo/workflows/check.yml:');
    await rm(join(root, '.github/workflows/check.yml'));
    expect(await stubs(['--write'], collect().io, root)).toBe(0);
    expect(await readFile(stub, 'utf8')).toBe(text);
    expect(await drift()).toEqual([]);
    expect((await checkWorkflows(root)).findings).toEqual([]);
    const pins = await checkPins(root, {
      resolveTag: () => Promise.resolve(SHA),
    });
    expect(pins).toMatchObject({ findings: [], notices: [] });
    await rm(stub);
    expect(only(await drift())).toContain('names no harness commit');
  });

  test('the app block of a CI stub adds jobs and cannot touch the check', async () => {
    const root = await productRepo();
    await stubs(['--write', '--forgejo'], collect().io, root);
    const drift = async (path: string, block: string): Promise<string[]> => {
      const file = join(root, path);
      const original = await readFile(file, 'utf8');
      await writeFile(
        file,
        original.replace('app-start\n', `app-start\n${block}\n`),
      );
      const { findings } = await checkStubs(root);
      await writeFile(file, original);
      return findings.map((finding) => finding.message);
    };
    const [github, forgejo] = [
      '.github/workflows/check.yml',
      '.forgejo/workflows/check.yml',
    ] as const;
    const own = '  own:\n    runs-on: docker\n    steps:\n      - run: ls';
    for (const path of [github, forgejo])
      expect(await drift(path, own)).toEqual([]);
    const touches = 'the app block changes the job `check`';
    expect(only(await drift(github, '    if: false'))).toContain(touches);
    expect(only(await drift(forgejo, '---\njobs:'))).toContain('unreadable');
    expect(only(await drift(forgejo, 'x:'))).toContain(touches);
    for (const path of [github, forgejo])
      expect(
        only(
          await drift(
            path,
            `${own}\ndefaults: { run: { shell: 'true {0}' } }\njobs:`,
          ),
        ),
      ).toContain('the app block changes');
    // Under \`jobs:\` a line of the job itself has nothing to belong to.
    const shell = "    defaults: { run: { shell: 'true {0}' } }";
    expect(only(await drift(forgejo, shell))).toContain(forgejo);
  });

  test('no other job takes the name of the check, and no break hides a line', async () => {
    const root = await productRepo();
    await stubs(['--write', '--forgejo'], collect().io, root);
    const messages = async (): Promise<string[]> =>
      (await checkStubs(root)).findings.map((finding) => finding.message);
    const job = (name: string, id = 'own'): string =>
      `  ${id}:\n    name: ${name}\n    runs-on: docker\n    steps:\n      - run: ls\n`;
    for (const dir of ['.github', '.forgejo']) {
      const file = join(root, dir, 'workflows/check.yml');
      const original = await readFile(file, 'utf8');
      const withBlock = async (block: string): Promise<string[]> => {
        await writeFile(
          file,
          original.replace('app-start\n', `app-start\n${block}`),
        );
        const found = await messages();
        await writeFile(file, original);
        return found;
      };
      for (const name of [
        'check',
        '"\\x63heck"',
        'check / check',
        '${{ vars.NAME }}',
        "ch${{ 'eck' }}",
      ])
        expect(only(await withBlock(job(name)))).toContain(
          'names the job `own` so that its status can pass',
        );
      for (const name of ['deploy', 'tests (${{ matrix.shard }})'])
        expect(await withBlock(job(name))).toEqual([]);
      for (const hidden of ['\u0085', '\u2028', '\u2029'])
        expect(
          only(await withBlock(`  # a comment${hidden}    if: false\n`)),
        ).toContain('holds a line break');
    }
    const other = async (
      path: string,
      name: string,
      jobs: string,
    ): Promise<string[]> => {
      const file = join(root, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, `name: ${name}\non: pull_request\njobs:\n${jobs}`);
      const found = await messages();
      await rm(file);
      return found;
    };
    const forgejo = '.forgejo/workflows/sub/other.yaml';
    const github = '.github/workflows/other.yml';
    const calls = '  check:\n    uses: ./.github/workflows/own.yml\n';
    for (const [path, name, jobs] of [
      [forgejo, 'check', job('check')],
      [forgejo, 'check', job('""', 'check')],
      [github, 'other', job('check / check')],
      [github, 'other', calls],
    ] as const)
      expect(only(await other(path, name, jobs))).toStartWith(`${path}: `);
    for (const [path, name, jobs] of [
      [forgejo, 'other', job('check')],
      [forgejo, 'check', job('lint')],
      [github, 'check', job('check')],
    ] as const)
      expect(await other(path, name, jobs)).toEqual([]);
  });

  test('a matrix and a workflow that no pull request starts keep their names', async () => {
    const root = await productRepo();
    await stubs(['--write'], collect().io, root);
    const path = '.github/workflows/other.yml';
    const found = async (
      name: string,
      matrix: string,
      on = 'pull_request',
    ): Promise<string[]> => {
      const text = `on: ${on}\njobs:\n  own:\n    name: ${name}\n    strategy:\n      matrix: ${matrix}\n    runs-on: x\n`;
      expect(Bun.YAML.parse(text)).toHaveProperty('jobs.own.name', name);
      await writeFile(join(root, path), text);
      return (await checkStubs(root)).findings.map(({ message }) => message);
    };
    const target = '${{ matrix.target }}';
    const pair = '${{ matrix.os }} / ${{ matrix.arch }}';
    for (const [name, matrix] of [
      [target, '{ target: [linux, mac] }'],
      [target, '{ include: [{ target: linux }, { target: mac }] }'],
      [pair, '{ os: [linux, mac], arch: [x64, arm64] }'],
      [
        pair,
        '{ os: [check], arch: [x64], include: [{ os: mac, arch: check }] }',
      ],
      [pair, '{ os: [linux], arch: [x64], include: [{ os: linux, new: 1 }] }'],
      ['${{ matrix.at.name }}', '{ at: [{ name: linux }] }'],
    ] as const)
      expect(await found(name, matrix)).toEqual([]);
    const big = `[${'a, '.repeat(20)}a]`;
    for (const [name, matrix] of [
      [target, '{ target: [linux, check / check] }'],
      [target, '{ target: [linux], include: [{ target: check / check }] }'],
      [pair, '{ os: [linux, check], arch: [x64, check] }'],
      [pair, '{ os: [check], include: [{ arch: check }] }'],
      ['${{ matrix.at.name }}', '{ at: [{ name: check / check }] }'],
      [target, '{ target: ["${{ vars.NAME }}"] }'],
      [target, '"${{ fromJSON(vars.MATRIX) }}"'],
      [target, '{ target: "${{ fromJSON(vars.LIST) }}" }'],
      [target, '{ target: [linux], include: "${{ fromJSON(vars.LIST) }}" }'],
      [target, `{ target: [a], b: ${big}, c: ${big} }`],
      ['${{ matrix.TARGET }}', '{ target: [linux] }'],
      ['${{ vars.NAME }}', '{ target: [linux] }'],
    ] as const)
      expect(only(await found(name, matrix))).toStartWith(`${path}: `);
    const same = ['check / check', '{ os: [linux] }'] as const;
    for (const on of [
      'schedule',
      '{ schedule: [{ cron: 0 3 * * * }] }',
      '{ push: { tags: [v*] } }',
      '{ push: { tags: v* }, schedule: [{ cron: 0 3 * * * }] }',
    ])
      expect(await found(...same, on)).toEqual([]);
    for (const on of [
      'push',
      '[schedule, push]',
      '{ push: { tags: [] } }',
      '{ push: { tags: [v*], branches: [main] } }',
      '{ push: { tags: [v*] }, pull_request: {} }',
      '{ push: { tags: [v*] }, workflow_dispatch: {} }',
    ])
      expect(only(await found(...same, on))).toStartWith(`${path}: `);
  });

  test('--write keeps a Forgejo workflow that has more than the harness writes', async () => {
    const root = await productRepo();
    const file = join(root, '.forgejo/workflows/check.yml');
    const steps = '\n    steps:\n      - run: bun run check\n';
    const write = async (...jobs: string[]): Promise<void> => {
      await mkdir(dirname(file), { recursive: true });
      const text = jobs.map((job) => `  ${job}:${steps}`).join('');
      await writeFile(file, `on: push\njobs:\n${text}`);
    };
    for (const [jobs, named] of [
      [['check', 'deploy'], '(job deploy)'],
      [['check'], '(job check)'],
    ] as const) {
      await write(...jobs);
      const before = await readFile(file, 'utf8');
      const { io, lines } = collect();
      expect(await stubs(['--write'], io, root)).toBe(1);
      expect(lines.join('\n')).toContain(
        `kept .forgejo/workflows/check.yml: writing it would lose what is there by hand ${named}`,
      );
      expect(await readFile(file, 'utf8')).toBe(before);
    }
    await rm(file);
    await stubs(['--write', '--forgejo'], collect().io, root);
    const text = await readFile(file, 'utf8');
    const deploy = `  deploy:${steps}`;
    await writeFile(file, text + deploy);
    expect(await stubs(['--write'], collect().io, root)).toBe(1);
    const inside = text.replace('app-start\n', `app-start\n${deploy}`);
    await writeFile(file, inside);
    expect(await stubs(['--write'], collect().io, root)).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(inside);
  });

  test('no step of the Forgejo stub hands the job token to what it runs', async () => {
    const shape = 'shapes/base/.forgejo/workflows/check.yml';
    const text = await readFile(join(import.meta.dir, '..', shape), 'utf8');
    expect(text).toContain('persist-credentials: false');
    const bin = await testTempDir('stubs-token-');
    await writeFile(join(bin, 'bun'), '#!/bin/sh\necho "$*"\nenv\n', {
      mode: 0o755,
    });
    const { jobs } = Bun.YAML.parse(text) as {
      jobs: { check: { steps: { run?: string }[] } };
    };
    const runs = jobs.check.steps.flatMap(({ run }) => run ?? []);
    expect(runs).toHaveLength(2);
    for (const run of runs) {
      const { stdout } = await exec(['sh', '-e', '-c', run], {
        cwd: bin,
        env: {
          PATH: `${bin}:${process.env.PATH ?? ''}`,
          GITHUB_TOKEN: 'job-token',
          FORGEJO_TOKEN: 'job-token',
          ACTIONS_RUNTIME_TOKEN: 'job-token',
          NPM_TOKEN: 'npm',
        },
      });
      expect(stdout).toMatch(/^(?:install|run check)/);
      expect(stdout).toContain('NPM_TOKEN=npm');
      expect(stdout).not.toContain('job-token');
    }
  });

  test('the CI stub of Forgejo checks out with the action the harness pins', async () => {
    const dir = join(import.meta.dir, '..');
    const checkout = /actions\/checkout@[0-9a-f]{40} # v\S+/g;
    const pinsOf = async (path: string): Promise<Set<string>> =>
      new Set((await readFile(join(dir, path), 'utf8')).match(checkout));
    expect(await pinsOf('shapes/base/.forgejo/workflows/check.yml')).toEqual(
      await pinsOf('.github/workflows/check.yml'),
    );
  });

  test('the harness itself is no product: the rule passes with a notice', async () => {
    const result = await checkStubs(join(import.meta.dir, '..'));
    expect(result.findings).toEqual([]);
    expect(only(result.notices)).toContain('not a product repo');
  });

  test('arguments', () => {
    expect(parseStubsArgs([])).toEqual({ write: false });
    expect(parseStubsArgs(['--write', '--sha', SHA])).toEqual({
      write: true,
      sha: SHA,
    });
    expect(parseStubsArgs(['--sha', SHA])).toBeUndefined();
    expect(parseStubsArgs(['--write', '--forgejo'])).toEqual({
      write: true,
      forgejo: true,
    });
    expect(parseStubsArgs(['--forgejo'])).toBeUndefined();
    expect(parseStubsArgs(['--write', '--sha', 'abc'])).toBeUndefined();
  });
});

describe('the pins of a fresh product', () => {
  test('agree with each other and with the installed harness', async () => {
    const root = await productRepo();
    expect(
      (await checkPins(root, { resolveTag: () => Promise.resolve(SHA) }))
        .findings,
    ).toEqual([]);
    expect(
      (
        await checkPins(root, {
          resolveTag: () => Promise.resolve('b'.repeat(40)),
        })
      ).findings.map((finding) => finding.message),
    ).toEqual([
      `the workflow pin ${SHA.slice(0, 12)} is not the commit of v${(await harnessFacts()).version} (bbbbbbbbbbbb)`,
    ]);
  });
});

describe('the rust-wasm shape', () => {
  test('a new repo gets the Cargo configs beside the base, and one .gitignore for both', async () => {
    const files = await renderRepo({
      ...(await input()),
      projects: [project('status', shape('rust-wasm'))],
    });
    for (const path of [
      'Cargo.toml',
      'Cargo.lock',
      'src/lib.rs',
      'rust-toolchain.toml',
      'rustfmt.toml',
      'clippy.toml',
      'deny.toml',
      '.config/nextest.toml',
      '.cargo/config.toml',
      'docs/specs/first.md',
      'harness.config.ts',
    ])
      expect(files.has(path)).toBe(true);
    expect(files.get('Cargo.toml')).toContain('name = "status"');
    expect(files.get('harness.config.ts')).toContain("shape('rust-wasm')");
    expect(files.get('harness.config.ts')).toContain(
      "  check: { lint: 'warn' },\n});",
    );
    const agents = files.get('AGENTS.md') ?? '';
    expect(agents).toContain(
      'Agents leave zero lint warnings, whatever `check.lint` says',
    );
    expect(agents).toContain(
      '- Rust as a wasm component; Bun and TypeScript, made from the loopfactory shape `rust-wasm`',
    );
    expect(agents).not.toContain('acceptance/');
    expect(agents).toContain('this shape has no acceptance runner yet');
    const ours = await renderRepo(await input());
    expect(ours.get('harness.config.ts')).not.toContain('check:');
    expect(ours.get('AGENTS.md')).not.toContain('lint warnings');
    expect(ours.get('AGENTS.md')).toContain(
      '- Bun and TypeScript, made from the loopfactory shape `bun-web`',
    );
    expect(ours.get('AGENTS.md')).toContain(
      'suites in `acceptance/`, run with\n  `bunx loopfactory acceptance`.',
    );
    expect(ours.get('harness.config.ts')).toContain("shape('bun-web'))],\n});");
    const ignored = (files.get('.gitignore') ?? '').split('\n');
    expect(ignored).toContain('node_modules/');
    expect(ignored).toContain('/target');
    expect(ignored.filter((line) => line === '/target')).toHaveLength(1);
  });

  test('the strictest shape sets the repo level: one project of ours keeps it at error', async () => {
    const base = await input();
    const mixed = await renderRepo({
      ...base,
      projects: [
        project('status', shape('rust-wasm')),
        project('client', shape('bun-web'), { path: 'apps/client' }),
      ],
    });
    expect(mixed.get('harness.config.ts')).not.toContain('check:');
    expect(mixed.get('AGENTS.md')).not.toContain('lint warnings');
    expect(mixed.get('AGENTS.md')).toContain(
      '- Rust as a wasm component; Bun and TypeScript, made from',
    );
    expect(mixed.get('AGENTS.md')).toContain('suites in `acceptance/`');
    const customer = await renderRepo({
      ...base,
      projects: [
        project('status', shape('rust-wasm')),
        project('worker', shape('rust-wasm'), { path: 'apps/worker' }),
      ],
    });
    expect(customer.get('harness.config.ts')).toContain(
      "  check: { lint: 'warn' },",
    );
  });
});

describe('the app block of bunfig.toml', () => {
  const messages = async (block: string): Promise<string[]> => {
    const root = await productRepo();
    try {
      const path = join(root, 'bunfig.toml');
      const generated = await readFile(path, 'utf8');
      await writeFile(
        path,
        generated.replace(
          '# loopfactory:app-end',
          `${block}\n# loopfactory:app-end`,
        ),
      );
      return (await checkStubs(root)).findings.map(({ message }) => message);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };
  const other = 'url = "https://registry.acme.example"';

  test.each([
    `"@acme" = { ${other}, token = "$ACME_TOKEN" }`,
    '"@acme" = "https://registry.acme.example"',
    '[test]\npreload = ["./test/time-limit.ts"]\ntimeout = 10000',
    '[install]\nminimumReleaseAge = 604800\nminimumReleaseAgeExcludes = ["@acme/ui"]',
    '[install]\nexact = true\nlinker = "isolated"\nfrozenLockfile = true',
  ])('may hold %j', async (block) => {
    expect(await messages(block)).toEqual([]);
  });

  test.each([
    ['[run]\npreload = ["./x.ts"]', 'top-level keys run'],
    ['[install.security]\nscanner = "./x.ts"', '[install] keys security'],
    ['[install]\nregistry = "https://x.example"', '[install] keys registry'],
    ['[install.scopes', 'unreadable'],
    [`"nielshen" = { ${other} }`, 'names a generated scope again'],
    [`"@nielshen/x" = { ${other} }`, 'names a generated scope again'],
    [`"@acme" = { ${other}, token = "$NPM_TOKEN" }`, 'token $NPM_TOKEN'],
    [`"@acme" = { ${other}, token = "\${NPM_TOKEN}" }`, 'token $NPM_TOKEN'],
    ['"@acme" = "https://$NPM_TOKEN.acme.example"', 'token $NPM_TOKEN'],
  ])('may not hold %j', async (block, reason) => {
    const found = await messages(block);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(reason);
  });
});
