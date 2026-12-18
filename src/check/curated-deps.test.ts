import { describe, expect, test } from 'bun:test';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import { fixtureRepo } from '../quality/test-repo.ts';
import type { FixtureRepo } from '../quality/test-repo.ts';
import { checkCuratedDeps, parseCuratedConfig } from './curated-deps.ts';
import type { CuratedConfig } from './curated-deps.ts';
import { parseNpmList } from './curated-lists.ts';

/** Matches a string that holds `text`. */
function containing(text: string): string {
  return expect.stringContaining(text) as string;
}

const CRATES_TOML = `schema = 1

[[crate]]
name = "serde"
version = "=1.0.230"
features = ["derive"]

[[crate]]
name = "tokio"
default-features = false
features = ["rt"]

[[refused]]
name = "tokio"
features = ["net"]
instead = "the host's interfaces"
`;

const NPM_TOML = `schema = 1

[[package]]
name = "react"
use = "runtime"

[[package]]
name = "vite"
use = "dev"
`;

const LISTS = {
  'curated/crates.toml': CRATES_TOML,
  'curated/npm.toml': NPM_TOML,
};

function config(more: Partial<CuratedConfig> = {}): CuratedConfig {
  return { list: 'curated', paths: [], cargoRegistries: [], ...more };
}

async function findings(
  made: FixtureRepo,
  curated: CuratedConfig = config(),
  env: Record<string, string | undefined> = made.env,
): Promise<[string, string][]> {
  const result = await checkCuratedDeps(made.root, curated, env);
  return result.findings.map((finding) => [
    finding.file ?? '',
    finding.message,
  ]);
}

/** Whether cargo is on the PATH: the cases that run it need it. */
const CARGO = Bun.which('cargo') !== null;
if (!CARGO)
  process.stderr.write(
    'curated-deps: cargo is not on the PATH, its cargo cases are skipped\n',
  );

const member = (name: string, rest: string): string =>
  `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n\n${rest}`;

describe('curated-deps: the lists and the config', () => {
  test('a list of another schema or shape is refused', () => {
    expect(() => parseNpmList({ schema: 2 })).toThrow('schema must be 1');
    expect(() =>
      parseNpmList({ schema: 1, package: [{ name: 'x', use: 'test' }] }),
    ).toThrow('x.use must be "runtime" or "dev"');
  });

  test('the config takes a directory or an object', () => {
    expect(parseCuratedConfig(undefined)).toBeUndefined();
    expect(parseCuratedConfig('curated')).toEqual(config());
    expect(
      parseCuratedConfig({
        list: 'node_modules/loopfactory-kit/curated',
        paths: ['templates/**'],
        cargoRegistries: ['sparse+https://cargo.example.invalid/index/'],
      }),
    ).toEqual({
      list: 'node_modules/loopfactory-kit/curated',
      paths: ['templates/**'],
      cargoRegistries: ['sparse+https://cargo.example.invalid/index/'],
    });
    for (const bad of [
      '/abs',
      '../up',
      '',
      3,
      { list: 'x', paths: 'y' },
      { list: 'x', cargoRegistries: [1] },
    ])
      expect(() => parseCuratedConfig(bad)).toThrow('curated');
  });
});

describe('curated-deps on a repo', () => {
  test('without a list the rule passes', async () => {
    const made = await fixtureRepo('curated-off-', {
      'package.json': '{"dependencies":{"left-pad":"1.3.0"}}',
    });
    expect(
      (await checkCuratedDeps(made.root, undefined, made.env)).findings,
    ).toEqual([]);
  });

  test('both lists are read and validated, with no manifest in the repo', async () => {
    const made = await fixtureRepo('curated-lists-', {
      'curated/crates.toml': 'schema = 2\n',
    });
    expect(await findings(made)).toEqual([
      ['', 'curated/crates.toml: schema must be 1'],
      ['', containing('curated/npm.toml not found')],
    ]);
  });

  test('a glob that matches no manifest fails', async () => {
    const made = await fixtureRepo('curated-glob-', {
      ...LISTS,
      'templates/app/package.json': '{"dependencies":{"react":"19.3.1"}}',
    });
    expect(
      await findings(made, config({ paths: ['tempaltes/**', 'templates/**'] })),
    ).toEqual([
      [
        '',
        'curated.paths: tempaltes/** matches no Cargo.toml or package.json, so the list holds nothing there',
      ],
    ]);
  });

  test('npm manifests in scope are held, others are not', async () => {
    const made = await fixtureRepo('curated-npm-', {
      ...LISTS,
      'package.json': '{"devDependencies":{"oxlint":"1.0.0"}}',
      'app/package.json':
        '{"dependencies":{"react":"19.3.1","vite":"8.4.2","left-pad":"1"}}',
    });
    expect(await findings(made, config({ paths: ['app/**'] }))).toEqual([
      [
        'app/package.json',
        'dependencies: vite is curated for build and test only: move it to devDependencies, so it never ships',
      ],
      ['app/package.json', containing('left-pad is not on the curated list')],
    ]);
  });

  test('a pnpm workspace in scope fails: only Bun workspaces are held', async () => {
    const made = await fixtureRepo('curated-pnpm-', {
      ...LISTS,
      'app/package.json': '{"dependencies":{"react":"19.3.1"}}',
      'app/pnpm-workspace.yaml': 'catalog:\n  react: github:evil/react\n',
      'other/pnpm-workspace.yaml': 'packages: []\n',
    });
    expect(await findings(made, config({ paths: ['app/**'] }))).toEqual([
      [
        'app/pnpm-workspace.yaml',
        containing('only Bun workspaces are supported'),
      ],
    ]);
  });

  test('the root manifest and a root pnpm workspace are held whatever paths says', async () => {
    const made = await fixtureRepo('curated-root-', {
      ...LISTS,
      'package.json': JSON.stringify({
        workspaces: ['apps/*'],
        devDependencies: { oxlint: '1.0.0' },
        catalog: { react: 'npm:left-pad@1' },
        overrides: { react: 'github:evil/react' },
      }),
      'pnpm-workspace.yaml': 'packages: []\n',
      'apps/a/package.json': '{"dependencies":{"react":"catalog:"}}',
    });
    expect(await findings(made, config({ paths: ['apps/**'] }))).toEqual([
      ['package.json', containing('overrides: react: github:evil/react')],
      [
        'package.json',
        containing('catalog: left-pad is not on the curated list'),
      ],
      ['pnpm-workspace.yaml', containing('only Bun workspaces are supported')],
    ]);
  });

  test('every .npmrc and bunfig.toml may name only the npm registry', async () => {
    const made = await fixtureRepo('curated-registry-', {
      ...LISTS,
      '.npmrc':
        'registry=https://registry.npmjs.org/\n; registry=https://ignored.invalid/\n',
      'bunfig.toml': '[install]\nregistry = "https://registry.npmjs.org"\n',
      'apps/a/.npmrc':
        '@evil:registry=https://evil.invalid/\nregistry = "https://evil.invalid/"\n',
      'apps/a/bunfig.toml':
        '[install]\nregistry = { url = "https://evil.invalid/" }\n\n[install.scopes]\nloopfactory = "https://evil.invalid/"\n',
      'apps/b/bunfig.toml': '[install\n',
    });
    expect(await findings(made)).toEqual([
      [
        'apps/a/.npmrc',
        '@evil:registry is https://evil.invalid/: npm packages come from https://registry.npmjs.org/ only',
      ],
      [
        'apps/a/.npmrc',
        'registry is https://evil.invalid/: npm packages come from https://registry.npmjs.org/ only',
      ],
      [
        'apps/a/bunfig.toml',
        'install.registry is https://evil.invalid/: npm packages come from https://registry.npmjs.org/ only',
      ],
      [
        'apps/a/bunfig.toml',
        'install.scopes.loopfactory is https://evil.invalid/: npm packages come from https://registry.npmjs.org/ only',
      ],
      ['apps/b/bunfig.toml', 'is not valid TOML'],
    ]);
  });

  // Runs the real cargo; skipped where it is not on the PATH.
  test.skipIf(!CARGO)(
    'a Cargo workspace: members pass; git, outside path, unlisted crates and [features] fail',
    async () => {
      const outside = await realpath(await testTempDir('curated-outside-'));
      await mkdir(join(outside, 'src'), { recursive: true });
      await writeFile(join(outside, 'Cargo.toml'), member('vendored', ''));
      await writeFile(join(outside, 'src', 'lib.rs'), '');
      const made = await fixtureRepo('curated-cargo-', {
        ...LISTS,
        'Cargo.toml':
          '[workspace]\nmembers = ["crates/*"]\n\n[workspace.dependencies]\nserde = { version = "=1.0.230", features = ["derive"] }\n',
        'crates/domain/Cargo.toml': member('domain', '[dependencies]\n'),
        'crates/domain/src/lib.rs': '',
        'crates/app/Cargo.toml': member(
          'app',
          `[dependencies]\ndomain = { path = "../domain" }\nserde.workspace = true\nleftpad = "1"\nfoo = { git = "https://example.invalid/foo.git" }\ntokio = { version = "1", default-features = false, features = ["rt"] }\n\n[dev-dependencies]\nvendored = { path = "${outside}" }\n\n[features]\ndefault = ["tokio/net"]\n`,
        ),
        'crates/app/src/lib.rs': '',
      });
      expect(await findings(made, config(), process.env)).toEqual([
        ['crates/app/Cargo.toml', containing('foo: a git dependency')],
        [
          'crates/app/Cargo.toml',
          containing('leftpad is not on the curated list'),
        ],
        [
          'crates/app/Cargo.toml',
          containing('vendored: a path dependency outside the repo'),
        ],
        [
          'crates/app/Cargo.toml',
          "[features] default: tokio: feature net is refused: use the host's interfaces",
        ],
      ]);
    },
  );

  // Runs the real cargo; skipped where it is not on the PATH.
  test.skipIf(!CARGO)(
    'another registry, [patch] and a source replacement fail',
    async () => {
      const made = await fixtureRepo('curated-sources-', {
        ...LISTS,
        'Cargo.toml': `${member(
          'app',
          '[dependencies]\nserde = { version = "=1.0.230", features = ["derive"], registry = "evil" }\n',
        )}\n[patch.crates-io]\nserde = { git = "https://example.invalid/serde.git" }\n`,
        'src/lib.rs': '',
        '.cargo/config.toml':
          '[registries.evil]\nindex = "sparse+https://evil.invalid/index/"\n\n[source.crates-io]\nreplace-with = "vendored"\n\n[source.vendored]\ndirectory = "vendor"\n',
      });
      expect(await findings(made, config(), process.env)).toEqual([
        ['Cargo.toml', containing('[patch.crates-io] swaps crates')],
        [
          'Cargo.toml',
          'serde: from sparse+https://evil.invalid/index/, a registry the curated list does not allow; only crates.io',
        ],
        [
          '.cargo/config.toml',
          containing('[source] swaps where crates come from'),
        ],
      ]);
    },
  );

  // Runs the real cargo; skipped where it is not on the PATH.
  test.skipIf(!CARGO)(
    '[replace] fails, and so do patches where metadata fails',
    async () => {
      const made = await fixtureRepo('curated-replace-', {
        ...LISTS,
        'Cargo.toml': `${member('app', '')}\n[replace]\n"serde:1.0.230" = { git = "https://example.invalid/serde.git" }\n\n[patch.crates-io]\nserde = { git = "https://example.invalid/serde.git" }\n`,
        'src/lib.rs': '',
      });
      expect(await findings(made, config(), process.env)).toEqual([
        ['Cargo.toml', containing('cannot specify both [replace] and [patch]')],
        ['Cargo.toml', containing('[patch.crates-io] swaps crates')],
        ['Cargo.toml', containing('[replace] swaps crates')],
      ]);
    },
  );

  test('metadata that cannot be read fails closed', async () => {
    const made = await fixtureRepo('curated-broken-', {
      ...LISTS,
      'Cargo.toml': member('app', ''),
      'src/lib.rs': '',
    });
    const cargo = async (script: string): Promise<[string, string][]> => {
      const bin = await testTempDir('curated-fake-cargo-');
      await writeFile(join(bin, 'cargo'), `#!/bin/sh\n${script}\n`, {
        mode: 0o755,
      });
      return findings(made, config(), {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
      });
    };
    expect(await cargo('echo broken manifest >&2; exit 101')).toEqual([
      ['Cargo.toml', 'cargo metadata failed: broken manifest'],
    ]);
    expect(await cargo('echo not-json')).toEqual([
      ['Cargo.toml', 'cargo metadata printed no workspace it could read'],
    ]);
  });
});
