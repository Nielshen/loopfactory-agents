import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { toolchainProjects } from '../affected.ts';
import { checkHostSeam } from '../check/host-seam.ts';
import { checkLoosened } from '../check/loosened.ts';
import { exec } from '../check/shared.ts';
import { checkToolchainConfig, shapeFile } from '../check/toolchain-config.ts';
import { SHAPES_DIR, harnessFacts } from '../harness-facts.ts';
import { testTempDir } from '../machine/test-temp.ts';
import { project, shape, shapeDefinition } from '../shape.ts';
import { renderProject, renderRepo } from '../stubs.ts';
import {
  FORBIDDEN_LINTS,
  SHAPE_DENIED,
  SHAPE_DENIED_EXPECTED,
} from './cargo-lints.ts';
import {
  RUST_CHANNEL,
  WASM_TARGET,
  cargo,
  rustNative,
  rustNativeSteps,
} from './cargo.ts';
import { missingGates, stepKey } from './toolchain.ts';
import type { ProjectContext, Step } from './toolchain.ts';
import { toolchainById, toolchainsAt } from './index.ts';

const PROJECT: ProjectContext = {
  path: '.',
  offline: false,
  ci: false,
  lint: 'error',
  artifacts: [],
};
const SHAPE_PROJECT = join(SHAPES_DIR, 'rust-native', 'project');

describe('the rust-native toolchain', () => {
  test('covers every required gate, online and offline', () => {
    expect(missingGates(rustNative, PROJECT)).toEqual([]);
    expect(missingGates(rustNative, { ...PROJECT, offline: true })).toEqual([]);
  });

  test('runs standard Cargo steps without wasm targets, wit snapshots, web builds or wasm-tools', () => {
    const steps = rustNativeSteps(PROJECT);
    expect(steps.map((step) => step.name)).toEqual([
      'rustfmt',
      'clippy',
      'nextest',
      'doctest',
      'rustdoc',
      'machete',
      'deny',
      'llvm-cov',
    ]);
    for (const step of steps) {
      expect(step.command).not.toContain(WASM_TARGET);
      expect(step.command).not.toContain('wasm32-wasip3');
      expect(step.command).not.toContain('wasm-tools');
    }
    expect(rustNative.tools.map((tool) => tool.name)).not.toContain(
      'wasm-tools',
    );
    expect(rustNative.affects).not.toContain('wit/**');
    expect(rustNative.affects).not.toContain('web/**');
  });

  test('every cargo call is locked online and frozen offline; deny fetches nothing offline', () => {
    const cargoCalls = (offline: boolean): string[][] =>
      rustNativeSteps({ ...PROJECT, offline, ci: true, diff: 'pr.diff' })
        .map((step) => [...step.command])
        .filter(
          (command) =>
            command[0] === 'cargo' &&
            !['fmt', 'machete', 'mutants'].includes(command[1] ?? ''),
        );
    for (const command of cargoCalls(false))
      expect(command).toContain('--locked');
    for (const command of cargoCalls(true))
      expect(command).toContain('--frozen');
    const deny = rustNativeSteps({ ...PROJECT, offline: true }).find(
      (step) => step.name === 'deny',
    );
    expect(deny?.command).toEqual([
      'cargo',
      'deny',
      '--frozen',
      '--offline',
      '--workspace',
      'check',
      '--allow',
      'unused-wrapper',
    ]);
  });

  test('forbids every forbidden lint in clippy and changes cache key between warn and error', () => {
    const flagged = (step: Step, flag: string): string[] => {
      const args = step.env?.CARGO_ENCODED_RUSTFLAGS?.split('\u001F') ?? [];
      return args.flatMap((arg, index) =>
        args[index - 1] === flag ? [arg] : [],
      );
    };
    const strict = rustNativeSteps(PROJECT);
    const lenient = rustNativeSteps({ ...PROJECT, lint: 'warn' });
    const strictClippy = strict.find((step) => step.name === 'clippy');
    const lenientClippy = lenient.find((step) => step.name === 'clippy');
    if (strictClippy === undefined || lenientClippy === undefined)
      throw new Error('no clippy step');
    expect(flagged(strictClippy, '-F')).toEqual([...FORBIDDEN_LINTS]);
    expect(flagged(lenientClippy, '-F')).toEqual([...FORBIDDEN_LINTS]);
    expect(flagged(strictClippy, '-D')).toEqual(['warnings']);
    expect(flagged(lenientClippy, '-D')).toEqual([]);
    expect(lenientClippy.showOutput).toBe(true);
    expect(stepKey(strictClippy)).not.toBe(stepKey(lenientClippy));
  });

  test('builds a native release binary within its size budget without wasm-tools', () => {
    const steps = rustNativeSteps({
      ...PROJECT,
      artifacts: [{ path: 'target/release/service', maxBytes: 15_000_000 }],
      buildDir: '../../shared/target',
    }).filter((step) => step.gates.includes('artifact'));
    expect(steps.map((step) => step.name)).toEqual([
      'binary:target/release/service',
    ]);
    expect(steps[0]?.command).toEqual([
      'cargo',
      'build',
      '--locked',
      '--workspace',
      '--release',
    ]);
    expect(steps[0]?.sizeBudget).toEqual({
      path: '../../shared/target/release/service',
      maxBytes: 15_000_000,
    });
  });

  test('toolchainsAt selects rustNative for rust-native and cargo for rust-wasm', async () => {
    const dir = await testTempDir('rust-native-toolchains-');
    try {
      await writeFile(join(dir, 'Cargo.toml'), '[package]\n');
      expect(toolchainsAt(dir, 'rust-native')).toEqual([rustNative]);
      expect(toolchainsAt(dir, 'rust-wasm')).toEqual([cargo]);
      expect(toolchainsAt(dir, 'bun-web')).toEqual([cargo]);
      expect(toolchainsAt(dir, 'no-shape')).toEqual([cargo]);
      expect(toolchainById('rust-native')).toBe(rustNative);
      expect(
        toolchainProjects(
          dir,
          [{ name: 'svc', path: '.', shape: 'rust-native', stages: {} }],
          ['wit/world.wit'],
        ),
      ).toEqual([]);
      expect(
        toolchainProjects(
          dir,
          [{ name: 'svc', path: '.', shape: 'rust-native', stages: {} }],
          ['src/lib.rs'],
        ).map((entry) => entry.name),
      ).toEqual(['svc']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('the rust-native shape and toolchain agree', () => {
  test('the shape holds every config the toolchain lists, has no wasm32 target and bans the WASI crates', async () => {
    expect(shapeDefinition('rust-native').toolchains).toEqual(['rust-native']);
    for (const config of [
      ...rustNative.configs,
      ...(rustNative.memberConfigs ?? []),
    ])
      expect(await shapeFile('rust-native', config, 'app')).toBeString();
    const toolchain = await readFile(
      join(SHAPE_PROJECT, 'rust-toolchain.toml'),
      'utf8',
    );
    expect(toolchain).toContain(`channel = "${RUST_CHANNEL}"`);
    expect(toolchain).not.toContain('wasm32');
    const deny = (await shapeFile('rust-native', 'deny.toml', 'app')) ?? '';
    expect(deny).toMatch(/^allow-build-scripts = \[\]$/mu);
    expect(deny).not.toContain('wasm32');
    const bans = Bun.TOML.parse(deny) as {
      bans: { deny: { crate: string; wrappers?: string[] }[] };
    };
    expect(
      bans.bans.deny
        .filter((entry) => entry.wrappers === undefined)
        .map((entry) => entry.crate),
    ).toEqual([
      'wstd',
      'wasi',
      'wasip2',
      'wasip3',
      'wit-bindgen',
      'wit-bindgen-rt',
      'wit-bindgen-rust-macro',
    ]);
    // The direct dependents in the tree of axum 0.8.9, tower-http 0.6.11 and
    // reqwest 0.13.5 (`cargo metadata`); a product cannot add a wrapper.
    const wrappers = Object.fromEntries(
      bans.bans.deny.map((entry) => [entry.crate, entry.wrappers ?? []]),
    );
    for (const [crate, dependents] of Object.entries({
      axum: ['app'],
      'axum-core': ['axum'],
      hyper: ['axum', 'hyper-rustls', 'hyper-util', 'reqwest'],
      'hyper-util': ['axum', 'hyper-rustls', 'reqwest'],
      'http-body': [
        'axum',
        'axum-core',
        'http-body-util',
        'hyper',
        'hyper-util',
        'reqwest',
        'tower-http',
      ],
      'http-body-util': ['axum', 'axum-core', 'reqwest', 'tower-http'],
      tower: ['axum', 'reqwest', 'tower-http'],
      'tower-layer': ['axum', 'axum-core', 'tower', 'tower-http'],
      'tower-service': [
        'axum',
        'axum-core',
        'hyper-rustls',
        'hyper-util',
        'reqwest',
        'tower',
        'tower-http',
      ],
      'tower-http': ['app', 'reqwest'],
      reqwest: ['app'],
    }))
      expect([
        crate,
        dependents.filter((name) => wrappers[crate]?.includes(name) !== true),
      ]).toEqual([crate, []]);
    for (const target of [
      'x86_64-unknown-linux-gnu',
      'aarch64-unknown-linux-gnu',
      'aarch64-apple-darwin',
    ])
      expect(deny).toContain(`"${target}"`);
    const manifest = Bun.TOML.parse(
      await readFile(join(SHAPE_PROJECT, 'Cargo.toml.tmpl'), 'utf8'),
    ) as {
      lib?: Record<string, unknown>;
      workspace: { lints: Record<string, Record<string, unknown>> };
    };
    expect(manifest.lib).toEqual({ name: 'app' });
    const denied = Object.entries(manifest.workspace.lints).flatMap(
      ([tool, lints]) =>
        Object.entries(lints)
          .filter(([, level]) => level === 'deny' || level === 'forbid')
          .map(([name]) => (tool === 'rust' ? name : `${tool}::${name}`)),
    );
    expect(
      denied.filter((name) => !SHAPE_DENIED_EXPECTED.includes(name)),
    ).toEqual([...SHAPE_DENIED]);
    expect(
      denied.filter((name) => SHAPE_DENIED_EXPECTED.includes(name)),
    ).toEqual([...SHAPE_DENIED_EXPECTED]);
  });

  test('only a repo root gets a tsconfig.json: a nested project has no TypeScript to check', async () => {
    const input = {
      app: 'service',
      product: {
        summary: 'A native Rust service.',
        domain: 'testing',
        dataBoundary: 'public',
        owner: 'octo',
      },
      projects: [project('service', shape('rust-native'))],
      sha: '0'.repeat(40),
      harness: await harnessFacts(),
    } as const;
    expect((await renderRepo(input)).has('tsconfig.json')).toBe(true);
    const nested = project('service', shape('rust-native'), {
      path: 'apps/service',
    });
    expect([...(await renderProject(input, nested)).keys()]).not.toContain(
      'apps/service/tsconfig.json',
    );
  });

  test('a rendered rust-native repo passes toolchain-config, loosened and skips host-seam', async () => {
    const root = await testTempDir('rust-native-repo-');
    try {
      const entry = project('service', shape('rust-native'));
      const files = await renderRepo({
        app: 'service',
        product: {
          summary: 'A native Rust service.',
          domain: 'testing',
          dataBoundary: 'public',
          owner: 'octo',
        },
        projects: [entry],
        sha: '0'.repeat(40),
        harness: await harnessFacts(),
      });
      expect([...files.keys()].some((path) => path.startsWith('wit/'))).toBe(
        false,
      );
      expect([...files.keys()].some((path) => path.startsWith('web/'))).toBe(
        false,
      );
      expect(files.get('AGENTS.md')).toContain('Rust (native)');
      for (const [path, content] of files) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), content);
      }
      await mkdir(join(root, 'node_modules', '@nielshen'), { recursive: true });
      await symlink(
        join(import.meta.dir, '..', '..'),
        join(root, 'node_modules', '@nielshen', 'loopfactory'),
      );
      await writeFile(join(root, 'app.toml'), 'schema = 1\n');
      await exec(['git', 'init', '-q', '-b', 'main'], { cwd: root });
      await exec(['git', 'add', '-A'], { cwd: root });
      expect((await checkToolchainConfig(root)).findings).toEqual([]);
      const loosened = await checkLoosened(root, [entry], {});
      expect(loosened.findings).toEqual([]);
      expect(loosened.notices).toEqual([
        expect.stringContaining(
          'src/main.rs:15: #[expect(clippy::disallowed_methods)]: the one implementation of the Clock trait',
        ),
      ]);
      expect((await checkHostSeam(root, undefined, [entry])).findings).toEqual(
        [],
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
