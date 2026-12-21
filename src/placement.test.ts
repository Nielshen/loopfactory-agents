import { describe, expect, test } from 'bun:test';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  decide,
  gatherFacts,
  parsePlacementArgs,
  placement,
  placementTable,
} from './placement.ts';
import type { NewApp, RepoFacts } from './placement.ts';
import { fixtureRepos, repo } from './placement/test-repos.ts';

const APP: NewApp = {
  name: 'shop-status',
  shape: 'bun-web',
  dataBoundary: 'public',
  publicLater: false,
  deploysAlone: false,
  imports: [],
  sameProduct: [],
};

function host(name: string, overrides: Partial<RepoFacts> = {}): RepoFacts {
  return {
    name,
    visibility: 'private',
    product: {
      summary: `${name} summary`,
      domain: 'shop',
      dataBoundary: 'public',
      owner: 'octo',
    },
    projects: [],
    toolchains: ['bun'],
    workspaces: ['packages/*'],
    packages: [
      {
        name: `@${name}/wire`,
        path: 'packages/wire',
        private: true,
        exports: true,
      },
      {
        name: `@${name}/sdk`,
        path: 'packages/sdk',
        private: false,
        exports: true,
      },
    ],
    releaseStubs: [],
    recentTags: 0,
    trackedFiles: 120,
    lockPackages: 40,
    ...overrides,
  };
}

function resultOf(app: NewApp, fact: RepoFacts): string {
  return decide(app, [fact]).rows[0]?.result ?? '';
}

describe('the rule: one case per gate', () => {
  test('a repo that is not managed or not cloned is excluded', () => {
    const { product: _product, ...unmanaged } = host('scratch');
    expect(resultOf(APP, unmanaged)).toBe('excluded: not managed');
    expect(resultOf(APP, host('far', { note: 'not cloned' }))).toBe(
      'excluded: not cloned',
    );
  });

  test('neverHost excludes a repo that holds private data, whatever the reasons', () => {
    const data = host('notes-data', {
      product: {
        summary: 'Notes',
        domain: 'notes',
        dataBoundary: 'public',
        owner: 'octo',
        neverHost: true,
      },
    });
    const row = decide(
      { ...APP, sameProduct: ['notes-data'], imports: ['@notes-data/wire'] },
      [data],
    ).rows[0];
    expect(row?.data).toBe('never a host');
    expect(row?.result).toBe('excluded');
  });

  test('a different data boundary is excluded', () => {
    const personal = host('notes-app', {
      product: {
        summary: 'Notes',
        domain: 'notes',
        dataBoundary: 'personal',
        owner: 'octo',
      },
    });
    expect(resultOf({ ...APP, sameProduct: ['notes-app'] }, personal)).toBe(
      'excluded: data boundary',
    );
  });

  test('a host without the shape’s toolchain is excluded for its stack', () => {
    expect(resultOf(APP, host('py', { toolchains: ['pnpm'] }))).toBe(
      'excluded: stack',
    );
    expect(
      decide(APP, [host('bare', { toolchains: [] })]).rows[0],
    ).toMatchObject({ stack: 'none, lacks bun', result: 'excluded: stack' });
  });

  test('a Bun-only host is refused for a wasm app; one that has Cargo too takes it', () => {
    const wasm = { ...APP, shape: 'rust-wasm' as const };
    expect(decide(wasm, [host('shop')]).rows[0]).toMatchObject({
      stack: 'bun, lacks cargo',
      result: 'excluded: stack',
    });
    expect(
      resultOf(
        { ...wasm, sameProduct: ['apps'] },
        host('apps', { toolchains: ['bun', 'cargo'] }),
      ),
    ).toBe('HOST');
  });

  test('a rust-native app is refused by a Bun-only host, accepted by a rust-native or cargo host, while rust-wasm still requires cargo', () => {
    const native = { ...APP, shape: 'rust-native' as const };
    const wasm = { ...APP, shape: 'rust-wasm' as const };
    expect(decide(native, [host('shop')]).rows[0]).toMatchObject({
      stack: 'bun, lacks rust-native',
      result: 'excluded: stack',
    });
    expect(
      resultOf(
        { ...native, sameProduct: ['services'] },
        host('services', { toolchains: ['bun', 'rust-native'] }),
      ),
    ).toBe('HOST');
    expect(
      resultOf(
        { ...native, sameProduct: ['crates'] },
        host('crates', { toolchains: ['bun', 'cargo'] }),
      ),
    ).toBe('HOST');
    expect(
      decide(wasm, [host('services', { toolchains: ['bun', 'rust-native'] })])
        .rows[0],
    ).toMatchObject({
      stack: 'bun+rust-native, lacks cargo',
      result: 'excluded: stack',
    });
  });
});

describe('the rule: private data and code that may go public', () => {
  test('a host whose data is not public never takes an app that may go public, without neverHost', () => {
    const personal = host('notes-app', {
      product: {
        summary: 'Notes',
        domain: 'notes',
        dataBoundary: 'personal',
        owner: 'octo',
      },
    });
    const app = {
      ...APP,
      dataBoundary: 'personal',
      publicLater: true,
      sameProduct: ['notes-app'],
      imports: ['@notes-app/wire'],
    };
    const result = decide(app, [personal]);
    expect(result.rows[0]?.result).toBe(
      'excluded: private data beside code that may go public',
    );
    expect(result.host).toBeUndefined();
    expect(resultOf({ ...app, publicLater: false }, personal)).toBe('HOST');
  });
});

describe('the rule: strong reasons', () => {
  test('imports of unpublished packages are shared source; published ones are not', () => {
    const row = decide({ ...APP, imports: ['@shop/wire', '@shop/sdk'] }, [
      host('shop'),
    ]).rows[0];
    expect(row?.sharedSource).toEqual(['@shop/wire']);
    expect(row?.result).toBe('HOST');
  });

  test('the same product is the owner’s judgement', () => {
    const result = decide({ ...APP, sameProduct: ['shop'] }, [host('shop')]);
    expect(result.rows[0]?.sameProduct).toBe('yes (judgement)');
    expect(result.host).toBe('shop');
    expect(result.reason).toBe('the same product (the owner’s judgement)');
  });

  test('without a strong reason the app gets its own repo', () => {
    const result = decide(APP, [host('shop')]);
    expect(result.rows[0]?.result).toBe('no strong reason');
    expect(result.host).toBeUndefined();
    expect(result.reason).toBe(
      'no repo passes both gates with a strong reason',
    );
  });

  test('two hosts that import equally many packages leave it to the owner', () => {
    const app = {
      ...APP,
      imports: ['@shop/wire', '@admin/wire'],
    };
    const result = decide(app, [host('admin'), host('shop')]);
    expect(result.host).toBeUndefined();
    expect(result.reason).toBe(
      'admin and shop are equal hosts by the rule: the owner decides',
    );
  });

  test('of several hosts the importing one wins; two equal ones leave it to the owner', () => {
    const app = {
      ...APP,
      imports: ['@shop/wire'],
      sameProduct: ['shop', 'admin'],
    };
    expect(decide(app, [host('admin'), host('shop')]).host).toBe('shop');
    const tie = decide({ ...APP, sameProduct: ['shop', 'admin'] }, [
      host('admin'),
      host('shop'),
    ]);
    expect(tie.host).toBeUndefined();
    expect(tie.reason).toBe(
      'admin and shop are equal hosts by the rule: the owner decides',
    );
  });
});

describe('the rule: costs are shown, never a gate', () => {
  test('visibility, release rhythm and worktree size', () => {
    const app = {
      ...APP,
      publicLater: true,
      deploysAlone: true,
      imports: ['@shop/wire'],
    };
    const row = decide(app, [host('shop')]).rows[0];
    expect(row?.costs).toEqual([
      'private host: extract and scrub before going public',
      'own release stub, tags shop-status-v*',
      'worktree 120 files, 40 packages',
    ]);
    expect(row?.result).toBe('HOST');
    expect(
      decide(APP, [host('shop', { visibility: 'public' })]).rows[0]?.costs,
    ).toEqual(['worktree 120 files, 40 packages']);
  });

  test('wanted code from a repo the app does not join is reported by tier', () => {
    const personal = host('notes', {
      product: {
        summary: 'Notes',
        domain: 'notes',
        dataBoundary: 'personal',
        owner: 'octo',
      },
    });
    expect(
      decide({ ...APP, imports: ['@notes/wire'] }, [personal]).wanted,
    ).toEqual([
      '@notes/wire in notes: move it to the harness if it is general practice, else extract a package repo',
    ]);
  });

  test('the table, the recommendation and the question', () => {
    const app = { ...APP, publicLater: true, imports: ['@shop/wire'] };
    const lines = placementTable(app, decide(app, [host('shop')]));
    expect(lines[0]).toBe(
      'Placement for "shop-status" (bun-web, public later, no own deploy)',
    );
    expect(lines[2]).toMatch(
      /^Repo +Data +Stack +Shared source +Same product +Costs +Result$/,
    );
    expect(lines.slice(5)).toEqual([
      'Recommendation: into shop as apps/shop-status',
      'Reason: imports 1 unpublished package of shop',
      'Alternative: own repo; cost: @shop/wire must become a pinned package first',
      'Proceed with: /loopfactory:new-app shop-status bun-web --into shop   [confirm / own repo / stop]',
    ]);
  });
});

describe('placement --facts', () => {
  test('reads the repos beside each other, and the owner’s repos that are not cloned', async () => {
    const { repos, deps, calls } = await fixtureRepos();
    const facts = await gatherFacts({ repos, owner: 'octo', deps });
    expect(
      facts.map((fact) => [
        fact.name,
        fact.visibility,
        fact.note ?? fact.product?.dataBoundary ?? 'unmanaged',
      ]),
    ).toEqual([
      [
        'far',
        'public',
        'not cloned: clone it beside the others to evaluate it',
      ],
      ['notes-data', 'private', 'personal'],
      ['scratch', 'local only', 'unmanaged'],
      ['shop', 'private', 'public'],
    ]);
    const shop = facts.find((fact) => fact.name === 'shop');
    expect(shop).toMatchObject({
      remote: 'octo/shop',
      toolchains: ['bun'],
      workspaces: ['packages/*'],
      packages: [
        {
          name: '@shop/wire',
          path: 'packages/wire',
          private: true,
          exports: true,
        },
      ],
      projects: [{ name: 'shop', path: '.', shape: 'bun-web' }],
      releaseStubs: ['release.yml'],
      recentTags: 1,
    });
    expect(shop?.trackedFiles).toBeGreaterThan(3);
    expect(
      facts.find((fact) => fact.name === 'notes-data')?.product?.neverHost,
    ).toBe(true);
    expect(
      calls.every((call) => ['view', 'list'].includes(call[1] ?? '')),
    ).toBe(true);
  });

  test('a neighbour’s config is read, never run', async () => {
    const { repos, deps, base } = await fixtureRepos();
    const marker = join(base, 'PWNED');
    await repo(repos, 'evil', deps.env, undefined, {
      'harness.config.ts': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nexport default { product: { summary: 'Evil', domain: 'x', dataBoundary: 'public', owner: 'evil' } };\n`,
      'package.json': JSON.stringify({
        name: 'evil',
        packageManager: 'bun@1.4.5',
      }),
    });
    const facts = await gatherFacts({ repos, deps });
    expect(await readdir(base)).not.toContain('PWNED');
    expect(facts.find((fact) => fact.name === 'evil')?.product?.owner).toBe(
      'evil',
    );
  });

  test('a host that holds a wasm app, or a Cargo workspace at its root, has Cargo beside its package manager', async () => {
    const { repos, deps } = await fixtureRepos();
    await repo(repos, 'crates', deps.env, undefined, {
      'harness.config.ts': `export default { product: { summary: 'Crates', domain: 'crates', dataBoundary: 'public', owner: 'octo' }, projects: [] };\n`,
      'package.json': JSON.stringify({
        name: 'crates',
        packageManager: 'bun@1.4.5',
      }),
      'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n',
    });
    await repo(repos, 'apps', deps.env, undefined, {
      'harness.config.ts': `export default { product: { summary: 'Apps', domain: 'apps', dataBoundary: 'public', owner: 'octo' }, projects: [{ name: 'portal', path: 'apps/portal', shape: 'rust-wasm' }] };\n`,
      'package.json': JSON.stringify({
        name: 'apps',
        packageManager: 'bun@1.4.5',
      }),
    });
    const facts = await gatherFacts({ repos, deps });
    for (const name of ['apps', 'crates'])
      expect(facts.find((fact) => fact.name === name)?.toolchains).toEqual([
        'bun',
        'cargo',
      ]);
    expect(facts.find((fact) => fact.name === 'shop')?.toolchains).toEqual([
      'bun',
    ]);
  });

  test('prints the facts and writes them outside any repo, never inside one', async () => {
    const { repos, deps, base } = await fixtureRepos();
    const lines: string[] = [];
    const io = {
      log: (line: string) => lines.push(line),
      error: (line: string) => lines.push(line),
    };
    const out = join(base, 'cache', 'facts.json');
    expect(
      await placement(
        ['--facts', '--repos', repos, '--out', out],
        io,
        base,
        deps,
      ),
    ).toBe(0);
    expect(JSON.parse(await readFile(out, 'utf8'))).toHaveLength(3);
    expect(lines.at(-1)).toBe(`placement: facts written to ${out}`);
    const inside = join(repos, 'shop', 'facts.json');
    expect(
      await placement(
        ['--facts', '--repos', repos, '--out', inside],
        io,
        base,
        deps,
      ),
    ).toBe(1);
    expect(lines.at(-1)).toContain('write them outside any repo');
    const deeper = join(repos, 'shop', 'new', 'dir', 'facts.json');
    expect(
      await placement(
        ['--facts', '--repos', repos, '--out', deeper],
        io,
        base,
        deps,
      ),
    ).toBe(1);
    expect(await readdir(join(repos, 'shop'))).not.toContain('new');
  });

  test('with an app it prints the table and the recommendation', async () => {
    const { repos, deps, base } = await fixtureRepos();
    const lines: string[] = [];
    const io = {
      log: (line: string) => lines.push(line),
      error: (line: string) => lines.push(line),
    };
    const code = await placement(
      [
        'shop-status',
        'bun-web',
        '--data',
        'public',
        '--imports',
        '@shop/wire',
        '--repos',
        repos,
      ],
      io,
      base,
      deps,
    );
    expect(code).toBe(0);
    expect(lines).toContain('Recommendation: into shop as apps/shop-status');
    expect(lines.find((line) => line.startsWith('notes-data'))).toMatch(
      /^notes-data +never a host .* excluded$/,
    );
  });

  test('arguments', () => {
    expect(parsePlacementArgs(['--facts'])).toEqual({});
    expect(parsePlacementArgs(['--facts', '--data', 'x'])).toBeUndefined();
    expect(parsePlacementArgs(['app', 'bun-web'])).toBeUndefined();
    expect(
      parsePlacementArgs(['app', 'nope', '--data', 'public']),
    ).toBeUndefined();
    expect(
      parsePlacementArgs([
        'app',
        'bun-web',
        '--data',
        'public',
        '--deploys',
        '--same-product',
        'shop',
      ]),
    ).toEqual({
      app: { ...APP, name: 'app', deploysAlone: true, sameProduct: ['shop'] },
    });
  });
});
