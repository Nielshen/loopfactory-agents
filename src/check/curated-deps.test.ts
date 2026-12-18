import { describe, expect, test } from 'bun:test';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import { fixtureRepo } from '../quality/test-repo.ts';
import {
  cargoReq,
  checkCuratedDeps,
  crateFindings,
  defaultClosure,
  npmFindings,
  parseCrateList,
  parseCuratedConfig,
  parseNpmList,
  workspacePackages,
} from './curated-deps.ts';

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
name = "futures"
version = "0.3.34"

[[crate]]
name = "axum"
default-features = false
features = ["matched-path"]

[[crate]]
name = "tokio"
default-features = false
features = ["rt", "sync"]

[[crate]]
name = "regex"

[[crate]]
name = "hyperless"
default-features = false

[[crate]]
name = "proptest"
use = "dev"

[[refused]]
name = "reqwest"
instead = "kit::http"

[[refused]]
name = "tokio"
features = ["net"]
instead = "the host's interfaces"

[[refused]]
name = "tonic"
features = ["transport"]
instead = "connectrpc"
`;

const NPM_TOML = `schema = 1

[[package]]
name = "react"
use = "runtime"

[[package]]
name = "vite"
use = "dev"
`;

const CRATES = parseCrateList(Bun.TOML.parse(CRATES_TOML));
const NPM = parseNpmList(Bun.TOML.parse(NPM_TOML));
const ROOT = '/repo';
const REGISTRY = 'registry+https://github.com/rust-lang/crates.io-index';

/** `cargo metadata --no-deps` output for one member with these dependencies. */
function metadata(deps: readonly DepInput[]): unknown {
  return {
    workspace_members: ['path+file:///repo/crates/app#0.1.0'],
    packages: [
      {
        id: 'path+file:///repo/crates/app#0.1.0',
        name: 'app',
        manifest_path: 'crates/app/Cargo.toml',
        dependencies: deps.map((dep) => ({
          name: dep.name,
          ...(dep.path === undefined
            ? { source: dep.source ?? REGISTRY }
            : { path: dep.path }),
          req: dep.req ?? '*',
          ...(dep.kind === undefined ? {} : { kind: dep.kind }),
          uses_default_features: dep.defaults ?? true,
          features: dep.features ?? [],
        })),
      },
    ],
  };
}

function crates(
  deps: readonly DepInput[],
  defaults?: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  return crateFindings(
    workspacePackages(metadata(deps)),
    CRATES,
    [ROOT],
    defaults,
  ).map((finding) => finding.message);
}

/** A dependency as the tests give it; `cargo metadata` prints the rest. */
interface DepInput {
  name: string;
  req?: string;
  kind?: string;
  features?: string[];
  defaults?: boolean;
  source?: string;
  path?: string;
}

function npm(manifest: unknown, file = 'web/package.json'): string[] {
  return npmFindings(file, manifest, NPM, [ROOT]).map(
    (finding) => finding.message,
  );
}

describe('curated-deps: Cargo', () => {
  test('listed crates with listed features and pins pass', () => {
    expect(
      crates([
        { name: 'serde', req: '=1.0.230', features: ['derive'] },
        { name: 'futures', req: '^0.3.34' },
        { name: 'axum', defaults: false, features: ['matched-path'] },
        { name: 'tokio', defaults: false, features: ['rt'] },
        { name: 'regex' },
        { name: 'proptest', kind: 'dev' },
      ]),
    ).toEqual([]);
  });

  test('an unlisted crate fails', () => {
    expect(crates([{ name: 'leftpad' }])).toEqual([
      containing('leftpad is not on the curated list'),
    ]);
  });

  test('a refused crate fails with what to use instead', () => {
    expect(crates([{ name: 'reqwest' }])).toEqual([
      'reqwest is refused by the curated list: use kit::http',
    ]);
    expect(crates([{ name: 'tonic' }])).toEqual([
      containing('tonic is not on the curated list (use connectrpc)'),
    ]);
  });

  test('an unlisted feature fails', () => {
    expect(
      crates([{ name: 'serde', req: '=1.0.230', features: ['derive', 'rc'] }]),
    ).toEqual([
      'serde: feature rc is not on its row of the curated list (allowed: derive)',
    ]);
  });

  test('a refused feature fails with what to use instead', () => {
    expect(
      crates([{ name: 'tokio', defaults: false, features: ['net'] }]),
    ).toEqual(["tokio: feature net is refused: use the host's interfaces"]);
  });

  test('default features fail where the row refuses them', () => {
    expect(crates([{ name: 'axum' }])).toEqual([
      'axum: its row refuses the default features: set default-features = false',
    ]);
  });

  test('a row without features allows only the crate default features', () => {
    const defaults = new Map([['regex', new Set(['std', 'unicode'])]]);
    expect(
      crates([{ name: 'regex', defaults: false, features: ['std'] }], defaults),
    ).toEqual([]);
    expect(
      crates([{ name: 'regex', features: ['pattern'] }], defaults),
    ).toEqual([
      "regex: feature pattern is not among the crate's default features, the only ones its row allows",
    ]);
    expect(crates([{ name: 'regex', features: ['std'] }])).toEqual([
      containing('which are not fetched'),
    ]);
  });

  test('a row that refuses the default set still allows its single default features', () => {
    const defaults = new Map([['hyperless', new Set(['matched-path'])]]);
    expect(
      crates(
        [{ name: 'hyperless', defaults: false, features: ['matched-path'] }],
        defaults,
      ),
    ).toEqual([]);
    expect(
      crates(
        [{ name: 'hyperless', defaults: false, features: ['ws'] }],
        defaults,
      ),
    ).toEqual([containing('feature ws is not among the crate')]);
  });

  test('a requirement other than the curated pin fails', () => {
    expect(
      crates([{ name: 'serde', req: '^1.0.230', features: ['derive'] }]),
    ).toEqual(['serde: requirement ^1.0.230 is not the curated pin =1.0.230']);
    expect(cargoReq('0.3.34')).toBe('^0.3.34');
    expect(cargoReq('=0.60.0')).toBe('=0.60.0');
  });

  test('a dev-only crate fails outside the dev-dependencies', () => {
    expect(crates([{ name: 'proptest' }])).toEqual([
      'proptest is curated for dev-dependencies only: move it to [dev-dependencies]',
    ]);
  });

  test('a git dependency fails', () => {
    expect(
      crates([
        { name: 'serde', source: 'git+https://example.invalid/serde.git#abc' },
      ]),
    ).toEqual([
      'serde: a git dependency (git+https://example.invalid/serde.git) is outside code; only registry crates of the curated list',
    ]);
  });

  test('workspace members and path dependencies inside the repo pass, outside ones fail', () => {
    expect(
      crates([
        { name: 'app-domain', path: '/repo/crates/domain' },
        { name: 'app', path: '/repo/crates/app', kind: 'dev' },
      ]),
    ).toEqual([]);
    expect(crates([{ name: 'vendored', path: '/elsewhere/vendored' }])).toEqual(
      [containing('a path dependency outside the repo')],
    );
  });

  test('the default closure follows features, not optional dependencies', () => {
    expect(
      defaultClosure({
        default: ['std', 'dep:extra', 'serde?/std'],
        std: ['alloc', 'memchr/std'],
        alloc: [],
      }),
    ).toEqual(new Set(['std', 'alloc', 'memchr']));
  });
});

describe('curated-deps: npm', () => {
  test('listed packages, workspace packages, the kit and the harness pass', () => {
    expect(
      npm({
        dependencies: {
          react: '19.3.1',
          '@loopfactory/tokens': 'workspace:*',
          '@loopfactory/files': '0.1.0',
          shared: 'workspace:^',
          local: 'file:../packages/local',
        },
        devDependencies: {
          vite: '8.4.2',
          react: '19.3.1',
          '@nielshen/loopfactory': 'github:Nielshen/loopfactory-agents#abc',
        },
      }),
    ).toEqual([]);
  });

  test('an unlisted package fails', () => {
    expect(npm({ dependencies: { 'left-pad': '1.3.0' } })).toEqual([
      containing('dependencies: left-pad is not on the curated list'),
    ]);
    expect(npm({ devDependencies: { zod: '4.0.0' } })).toEqual([
      containing('devDependencies: zod is not on the curated list'),
    ]);
  });

  test('a dev package fails where it ships', () => {
    for (const key of [
      'dependencies',
      'peerDependencies',
      'optionalDependencies',
    ])
      expect(npm({ [key]: { vite: '8.4.2' } })).toEqual([
        `${key}: vite is curated for build and test only: move it to devDependencies, so it never ships`,
      ]);
  });

  test('git, URL and outside path dependencies fail', () => {
    expect(
      npm({
        dependencies: {
          react: 'github:facebook/react#v19',
          a: 'git+https://example.invalid/a.git',
          b: 'owner/b#main',
          c: 'https://example.invalid/c.tgz',
          d: 'file:../../../outside',
        },
      }),
    ).toEqual([
      'dependencies: react: github:facebook/react fetches outside code from a git host or a URL; only registry packages of the curated list',
      'dependencies: a: git+https://example.invalid/a.git fetches outside code from a git host or a URL; only registry packages of the curated list',
      'dependencies: b: owner/b fetches outside code from a git host or a URL; only registry packages of the curated list',
      'dependencies: c: https://example.invalid/c.tgz fetches outside code from a git host or a URL; only registry packages of the curated list',
      containing(
        'd: a path dependency outside the repo (file:../../../outside)',
      ),
    ]);
  });

  test('an alias is held by the package it installs', () => {
    expect(npm({ dependencies: { r: 'npm:react@19.3.1' } })).toEqual([]);
    expect(npm({ dependencies: { react: 'npm:@evil/react@1' } })).toEqual([
      containing('@evil/react is not on the curated list'),
    ]);
  });
});

describe('curated-deps: the lists and the config', () => {
  test('a list of another schema is refused', () => {
    expect(() => parseNpmList({ schema: 2 })).toThrow('schema must be 1');
    expect(() =>
      parseNpmList({ schema: 1, package: [{ name: 'x', use: 'test' }] }),
    ).toThrow('x.use must be "runtime" or "dev"');
  });

  test('the config takes a directory or { list, paths }', () => {
    expect(parseCuratedConfig(undefined)).toBeUndefined();
    expect(parseCuratedConfig('curated')).toEqual({
      list: 'curated',
      paths: [],
    });
    expect(
      parseCuratedConfig({
        list: 'node_modules/loopfactory-kit/curated',
        paths: ['templates/**'],
      }),
    ).toEqual({
      list: 'node_modules/loopfactory-kit/curated',
      paths: ['templates/**'],
    });
    for (const bad of ['/abs', '../up', '', 3, { list: 'x', paths: 'y' }])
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

  test('a missing list fails', async () => {
    const made = await fixtureRepo('curated-missing-', {
      'package.json': '{}',
    });
    expect(
      (
        await checkCuratedDeps(
          made.root,
          { list: 'curated', paths: [] },
          made.env,
        )
      ).findings,
    ).toEqual([
      {
        message: containing('curated/npm.toml not found'),
      },
    ]);
  });

  test('npm manifests in scope are held, others are not', async () => {
    const made = await fixtureRepo('curated-npm-', {
      'curated/npm.toml': NPM_TOML,
      'curated/crates.toml': CRATES_TOML,
      'package.json': '{"devDependencies":{"oxlint":"1.0.0"}}',
      'app/package.json':
        '{"dependencies":{"react":"19.3.1","vite":"8.4.2","left-pad":"1"}}',
    });
    const result = await checkCuratedDeps(
      made.root,
      { list: 'curated', paths: ['app/**'] },
      made.env,
    );
    expect(result.findings).toEqual([
      {
        file: 'app/package.json',
        message:
          'dependencies: vite is curated for build and test only: move it to devDependencies, so it never ships',
      },
      {
        file: 'app/package.json',
        message: containing('left-pad is not on the curated list'),
      },
    ]);
  });

  test('a Cargo workspace: members pass, git, outside path and unlisted crates fail', async () => {
    const outside = await realpath(await testTempDir('curated-outside-'));
    await mkdir(join(outside, 'src'), { recursive: true });
    await writeFile(
      join(outside, 'Cargo.toml'),
      '[package]\nname = "vendored"\nversion = "0.1.0"\nedition = "2021"\n',
    );
    await writeFile(join(outside, 'src', 'lib.rs'), '');
    const member = (name: string, deps: string): string =>
      `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n\n${deps}`;
    const made = await fixtureRepo('curated-cargo-', {
      'curated/crates.toml': CRATES_TOML,
      'Cargo.toml':
        '[workspace]\nmembers = ["crates/*"]\n\n[workspace.dependencies]\nserde = { version = "=1.0.230", features = ["derive"] }\n',
      'crates/domain/Cargo.toml': member('domain', '[dependencies]\n'),
      'crates/domain/src/lib.rs': '',
      'crates/app/Cargo.toml': member(
        'app',
        `[dependencies]\ndomain = { path = "../domain" }\nserde.workspace = true\nleftpad = "1"\nfoo = { git = "https://example.invalid/foo.git" }\n\n[dev-dependencies]\nvendored = { path = "${outside}" }\n`,
      ),
      'crates/app/src/lib.rs': '',
    });
    const started = performance.now();
    const result = await checkCuratedDeps(
      made.root,
      { list: 'curated', paths: [] },
      process.env,
    );
    const took = performance.now() - started;
    expect(
      result.findings.map((finding) => [finding.file, finding.message]),
    ).toEqual([
      ['crates/app/Cargo.toml', containing('foo: a git dependency')],
      [
        'crates/app/Cargo.toml',
        containing('leftpad is not on the curated list'),
      ],
      [
        'crates/app/Cargo.toml',
        containing('vendored: a path dependency outside the repo'),
      ],
    ]);
    expect(took).toBeLessThan(5_000);
  });
});
