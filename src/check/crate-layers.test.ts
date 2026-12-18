/**
 * The cases on fixture workspaces run `cargo metadata`; without a working
 * cargo they are skipped, unless LOOPFACTORY_RUST=1 demands them. The
 * table and the attribute are tested without cargo too.
 */
import { describe, expect, test } from 'bun:test';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import {
  checkCrateLayers,
  forbidsUnsafe,
  layerFindings,
  parseMetadata,
} from './crate-layers.ts';
import type { CargoPackage, CrateLayers } from './crate-layers.ts';
import { exec } from './shared.ts';

const FIXTURES = join(import.meta.dir, 'fixtures', 'rust', 'crate-layers');
const LAYERS: CrateLayers = {
  app: { deps: ['app-api', 'app-domain'], pure: false },
  'app-api': { deps: ['app-domain'], pure: true },
  'app-domain': { deps: [], pure: true },
  'app-kit': { deps: [], pure: false },
};

const cargo =
  process.env.LOOPFACTORY_RUST === '1' ||
  (await exec(['cargo', '--version'], { cwd: import.meta.dir })).code === 0;

/** The green fixture workspace, with a violation's files over it. */
async function fixture(violation?: string): Promise<string> {
  const root = await testTempDir('crate-layers-');
  await cp(join(FIXTURES, 'green'), root, { recursive: true });
  if (violation !== undefined)
    await cp(join(FIXTURES, violation), root, { recursive: true });
  return root;
}

async function run(
  root: string,
  layers: CrateLayers | undefined = LAYERS,
): Promise<string[]> {
  const result = await checkCrateLayers(root, layers, undefined, process.env);
  expect(result.notices).toEqual([]);
  return result.findings.map(
    (finding) =>
      `${finding.file ?? ''}: ${finding.message.split(', which')[0] ?? ''}`,
  );
}

describe.skipIf(!cargo)('crate-layers on fixture workspaces', () => {
  test('green: every crate within its row, dev-dependencies aside, pure roots forbid unsafe code; under a second', async () => {
    const root = await fixture();
    const start = performance.now();
    expect(await run(root)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  test('a dependency outside the row is red, from a target table or a build table too', async () => {
    expect(await run(await fixture('outward'))).toEqual([
      'crates/api/Cargo.toml: app-api depends on app-kit (build)',
      'crates/domain/Cargo.toml: app-domain depends on app-kit',
    ]);
  });

  test('a pure crate whose root does not forbid unsafe code is red; deny and cfg_attr do not count', async () => {
    expect(await run(await fixture('unsafe'))).toEqual([
      'crates/api/src/lib.rs: app-api is a pure crate: its root starts with #![forbid(unsafe_code)]',
    ]);
  });

  test('a crate without a row and a row without a crate are red', async () => {
    const rest = Object.fromEntries(
      Object.entries(LAYERS).filter(([name]) => name !== 'app-kit'),
    );
    expect(
      await run(await fixture(), {
        ...rest,
        'app-gone': { deps: [], pure: false },
      }),
    ).toEqual([
      'crates/kit/Cargo.toml: app-kit has no row in rust.layers of harness.config.ts: every crate names the crates it may depend on',
      'harness.config.ts: rust.layers has a row for app-gone',
    ]);
  });

  test('a workspace cargo cannot read is red, not silently green', async () => {
    const root = await fixture();
    await Bun.write(join(root, 'Cargo.toml'), '[package\n');
    const findings = await run(root);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toStartWith('Cargo.toml: cargo metadata failed');
  });
});

describe('crate-layers without cargo', () => {
  test('no rust.layers: passes and runs nothing', async () => {
    const result = await checkCrateLayers(
      '/nonexistent-root',
      undefined,
      undefined,
      {},
    );
    expect(result.findings).toEqual([]);
  });

  test('without cargo on the PATH the finding says to install it', async () => {
    const root = await testTempDir('crate-layers-nocargo-');
    await Bun.write(join(root, 'Cargo.toml'), '[package]\nname = "app"\n');
    const result = await checkCrateLayers(root, LAYERS, undefined, {
      PATH: join(root, 'no-bin'),
    });
    expect(result.findings.map((finding) => finding.message)).toEqual([
      'cargo was not found, so the crate layers were not checked: install the toolchain the project pins (rust-toolchain.toml)',
    ]);
  });

  test('the table on read packages: dev-dependencies aside, one finding per crate it reaches', () => {
    const base = '/repo';
    const packages: CargoPackage[] = [
      {
        id: 'domain',
        name: 'app-domain',
        manifest: '/repo/crates/domain/Cargo.toml',
        dependencies: [
          { name: 'serde', kind: 'normal' },
          { name: 'axum', kind: 'normal' },
          { name: 'axum', kind: 'normal' },
          { name: 'proptest', kind: 'dev' },
        ],
        roots: ['/repo/crates/domain/src/lib.rs'],
      },
    ];
    const layers = { 'app-domain': { deps: ['serde'], pure: true } };
    expect(
      layerFindings(
        packages,
        layers,
        new Map([
          ['/repo/crates/domain/src/lib.rs', '#![forbid(unsafe_code)]\n'],
        ]),
        base,
      ).map((finding) => finding.message),
    ).toEqual([
      'app-domain depends on axum, which is not in its row of rust.layers (serde): dependencies point inward',
    ]);
    expect(
      layerFindings(packages, layers, new Map(), base).map(
        (finding) => finding.file,
      ),
    ).toEqual(['crates/domain/Cargo.toml', 'crates/domain/src/lib.rs']);
  });

  test('metadata: workspace members only, kind null is normal, test and build-script targets are no roots', () => {
    // cargo writes `null` for a normal dependency's kind.
    const dependencies: unknown = JSON.parse(
      '[{"name": "b", "kind": null}, {"name": "c", "kind": "build"}]',
    );
    expect(
      parseMetadata({
        workspace_members: ['a'],
        packages: [
          {
            id: 'a',
            name: 'a',
            manifest_path: '/r/Cargo.toml',
            dependencies,
            targets: [
              { kind: ['lib'], src_path: '/r/src/lib.rs' },
              { kind: ['cdylib', 'rlib'], src_path: '/r/src/lib.rs' },
              { kind: ['test'], src_path: '/r/tests/t.rs' },
              { kind: ['custom-build'], src_path: '/r/build.rs' },
            ],
          },
          { id: 'x', name: 'x', manifest_path: '/x/Cargo.toml' },
        ],
      }),
    ).toEqual([
      {
        id: 'a',
        name: 'a',
        manifest: '/r/Cargo.toml',
        dependencies: [
          { name: 'b', kind: 'normal' },
          { name: 'c', kind: 'build' },
        ],
        roots: ['/r/src/lib.rs'],
      },
    ]);
  });

  test('the forbid is one of the inner attributes the root starts with', () => {
    expect(forbidsUnsafe('#![forbid(unsafe_code)]\n')).toBe(true);
    expect(
      forbidsUnsafe(
        '//! Doc.\n/* c */\n#![doc = "]"]\n# ! [ forbid ( missing_docs, unsafe_code ) ]\n',
      ),
    ).toBe(true);
    expect(forbidsUnsafe('#![deny(unsafe_code)]\n')).toBe(false);
    expect(forbidsUnsafe('#![cfg_attr(all(), forbid(unsafe_code))]\n')).toBe(
      false,
    );
    expect(forbidsUnsafe('// #![forbid(unsafe_code)]\n')).toBe(false);
    expect(forbidsUnsafe('mod a;\n#![forbid(unsafe_code)]\n')).toBe(false);
    expect(forbidsUnsafe('const S: &str = "#![forbid(unsafe_code)]";\n')).toBe(
      false,
    );
  });
});
