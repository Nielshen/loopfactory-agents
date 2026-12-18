import { describe, expect, test } from 'bun:test';
import {
  cargoReq,
  crateFindings,
  defaultClosure,
  readWorkspace,
} from './curated-cargo.ts';
import { parseCrateList } from './curated-lists.ts';

/** Matches a string that holds `text`. */
function containing(text: string): string {
  return expect.stringContaining(text) as string;
}

const LIST = parseCrateList(
  Bun.TOML.parse(`schema = 1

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

[[crate]]
name = "tokio"
default-features = false
features = ["rt", "sync"]

[[crate]]
name = "regex"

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
`),
);
const ROOT = '/repo';
const CRATES_IO = 'registry+https://github.com/rust-lang/crates.io-index';
const SPARSE = 'sparse+https://index.crates.io/';
const PLATFORM = 'sparse+https://cargo.example.invalid/index/';
/** axum 0.8's default set: `tokio` switches on hyper and tokio's `net`. */
const AXUM_DEFAULTS = new Set([
  'form',
  'http1',
  'json',
  'matched-path',
  'original-uri',
  'query',
  'tokio',
  'tower-log',
  'tracing',
]);

/** `cargo metadata --no-deps` output for one member. */
function metadata(
  deps: readonly DepInput[],
  features: Record<string, string[]> = {},
): unknown {
  return {
    workspace_root: '/repo',
    workspace_members: ['path+file:///repo/crates/app#0.1.0'],
    packages: [
      {
        id: 'path+file:///repo/crates/app#0.1.0',
        name: 'app',
        manifest_path: 'crates/app/Cargo.toml',
        features,
        dependencies: deps.map((dep) => ({
          name: dep.name,
          ...(dep.path === undefined
            ? { source: dep.source ?? CRATES_IO }
            : { path: dep.path }),
          req: dep.req ?? '*',
          ...(dep.kind === undefined ? {} : { kind: dep.kind }),
          ...(dep.rename === undefined ? {} : { rename: dep.rename }),
          uses_default_features: dep.defaults ?? true,
          features: dep.features ?? [],
        })),
      },
    ],
  };
}

function crates(
  deps: readonly DepInput[],
  options: {
    features?: Record<string, string[]>;
    defaults?: Readonly<Record<string, ReadonlySet<string>>>;
    registries?: string[];
  } = {},
): string[] {
  const workspace = readWorkspace(metadata(deps, options.features));
  const fetched = Object.entries(options.defaults ?? {}).map(
    ([name, defaults]) => ({
      name,
      version: '0.8.9',
      source: CRATES_IO,
      defaults,
    }),
  );
  return crateFindings(
    workspace?.packages ?? [],
    { list: LIST, repo: [ROOT], registries: options.registries ?? [] },
    options.defaults === undefined ? undefined : fetched,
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
  rename?: string;
}

describe('curated-deps: Cargo dependencies', () => {
  test('listed crates with listed features and pins pass', () => {
    expect(
      crates([
        { name: 'serde', req: '=1.0.230', features: ['derive'] },
        { name: 'futures', req: '^0.3.34', source: SPARSE },
        { name: 'axum', defaults: false },
        { name: 'tokio', defaults: false, features: ['rt'] },
        { name: 'regex', kind: 'build' },
        { name: 'proptest', kind: 'dev' },
      ]),
    ).toEqual([]);
  });

  test('an unlisted crate fails, renamed or for a target', () => {
    expect(crates([{ name: 'leftpad' }])).toEqual([
      containing('leftpad is not on the curated list'),
    ]);
    expect(crates([{ name: 'leftpad', rename: 'pad', kind: 'build' }])).toEqual(
      [containing('leftpad is not on the curated list')],
    );
  });

  test('a refused crate fails with what to use instead', () => {
    expect(crates([{ name: 'reqwest' }])).toEqual([
      'reqwest is refused by the curated list: use kit::http',
    ]);
    expect(crates([{ name: 'tonic' }])).toEqual([
      containing('tonic is not on the curated list (use connectrpc)'),
    ]);
  });

  test('a requirement other than the curated pin fails', () => {
    expect(
      crates([{ name: 'serde', req: '^1.0.230', features: ['derive'] }]),
    ).toEqual(['serde: requirement ^1.0.230 is not the curated pin =1.0.230']);
    expect(cargoReq('0.3.34')).toBe('^0.3.34');
    expect(cargoReq('=0.60.0')).toBe('=0.60.0');
  });

  test('a dev-only crate fails as a normal or a build dependency', () => {
    for (const kind of [undefined, 'build'])
      expect(
        crates([{ name: 'proptest', ...(kind === undefined ? {} : { kind }) }]),
      ).toEqual([
        'proptest is curated for dev-dependencies only: move it to [dev-dependencies]',
      ]);
  });

  test('a git dependency and another registry fail; a configured registry passes', () => {
    expect(
      crates([
        { name: 'serde', source: 'git+https://example.invalid/serde.git#abc' },
      ]),
    ).toEqual([
      'serde: a git dependency (git+https://example.invalid/serde.git) is outside code; only registry crates of the curated list',
    ]);
    const evil = 'sparse+https://evil.invalid/index/';
    expect(
      crates([
        { name: 'serde', req: '=1.0.230', features: ['derive'], source: evil },
      ]),
    ).toEqual([
      `serde: from ${evil}, a registry the curated list does not allow; only crates.io`,
    ]);
    expect(
      crates(
        [
          {
            name: 'serde',
            req: '=1.0.230',
            features: ['derive'],
            source: PLATFORM,
          },
        ],
        { registries: [PLATFORM] },
      ),
    ).toEqual([]);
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

  test('metadata without a workspace is no workspace', () => {
    expect(readWorkspace(undefined)).toBeUndefined();
    expect(readWorkspace({ packages: [] })).toBeUndefined();
    expect(
      readWorkspace({
        workspace_root: '/repo',
        workspace_members: ['a'],
        packages: [],
      }),
    ).toBeUndefined();
  });
});

describe('curated-deps: Cargo features', () => {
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

  test('a row with default-features = false and no features allows no feature, not even a default one', () => {
    const defaults = { axum: AXUM_DEFAULTS };
    for (const feature of ['matched-path', 'tokio', 'http1'])
      expect(
        crates([{ name: 'axum', defaults: false, features: [feature] }], {
          defaults,
        }),
      ).toEqual([
        `axum: feature ${feature} is not on the curated list: its row refuses the default features and lists none, so it allows no feature; the row must list it`,
      ]);
  });

  test('a row without features or a default refusal allows the crate default features', () => {
    const defaults = { regex: new Set(['std', 'unicode']) };
    expect(
      crates(
        [{ name: 'regex', req: '^0.8', defaults: false, features: ['std'] }],
        {
          defaults,
        },
      ),
    ).toEqual([]);
    expect(
      crates([{ name: 'regex', req: '^0.8', features: ['pattern'] }], {
        defaults,
      }),
    ).toEqual([
      "regex: feature pattern is not among the crate's default features, the only ones its row allows",
    ]);
    expect(
      crates([{ name: 'regex', req: '^1', features: ['std'] }], { defaults }),
    ).toEqual([containing('which are not fetched')]);
    expect(crates([{ name: 'regex', features: ['std'] }])).toEqual([
      containing('which are not fetched'),
    ]);
  });

  test("features the member's own [features] switch on are held too", () => {
    const tokio = { name: 'tokio', defaults: false, features: ['rt'] };
    expect(crates([tokio], { features: { default: ['tokio/net'] } })).toEqual([
      "[features] default: tokio: feature net is refused: use the host's interfaces",
    ]);
    expect(
      crates([{ ...tokio, rename: 'tk' }], {
        features: { extra: ['tk?/fs', 'dep:tk', 'tk'] },
      }),
    ).toEqual([
      '[features] extra: tokio: feature fs is not on its row of the curated list (allowed: rt, sync)',
    ]);
    expect(
      crates([{ name: 'axum', defaults: false }], {
        features: { web: ['axum/default'] },
      }),
    ).toEqual([
      '[features] web: axum: its row refuses the default features: set default-features = false',
    ]);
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
