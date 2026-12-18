import { describe, expect, test } from 'bun:test';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { shapeFile } from '../check/toolchain-config.ts';
import { SHAPES_DIR } from '../harness-facts.ts';
import { testTempDir } from '../machine/test-temp.ts';
import { shapeDefinition } from '../shape.ts';
import {
  FORBIDDEN_LINTS,
  SHAPE_DENIED,
  SHAPE_DENIED_EXPECTED,
} from './cargo-lints.ts';
import { RUST_CHANNEL, WASM_TARGET, cargo, cargoSteps } from './cargo.ts';
import { effectiveLint, missingGates, stepKey } from './toolchain.ts';
import type { ProjectContext, Step } from './toolchain.ts';
import { toolchainById, toolchainsAt } from './index.ts';

const PROJECT: ProjectContext = {
  path: '.',
  offline: false,
  ci: false,
  lint: 'error',
  artifacts: [],
};
const SHAPE_PROJECT = join(SHAPES_DIR, 'rust-wasm', 'project');

describe('the cargo toolchain', () => {
  test('covers every required gate, online and offline', () => {
    expect(missingGates(cargo, PROJECT)).toEqual([]);
    expect(missingGates(cargo, { ...PROJECT, offline: true })).toEqual([]);
  });

  test('every cargo call is locked, and frozen offline; deny then fetches nothing', () => {
    const cargoCalls = (offline: boolean): string[][] =>
      cargoSteps({ ...PROJECT, offline, ci: true, diff: 'pr.diff' })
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
    const deny = cargoSteps({ ...PROJECT, offline: true }).find(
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
    expect(deny?.cacheable).toBe(false);
  });

  test('at warn, clippy and rustdoc report and pass; every other step is the same as at error', () => {
    const strict = cargoSteps(PROJECT);
    const lenient = cargoSteps({ ...PROJECT, lint: 'warn' });
    const lintSteps = new Set(['clippy', `clippy:${WASM_TARGET}`, 'rustdoc']);
    for (const step of lenient.filter((entry) => lintSteps.has(entry.name))) {
      expect(step.command).not.toContain('-D');
      expect(step.env?.RUSTDOCFLAGS).toBeUndefined();
      expect(step.showOutput).toBe(true);
    }
    expect(
      strict.find((step) => step.name === 'rustdoc')?.env?.RUSTDOCFLAGS,
    ).toBe('-D warnings');
    expect(lenient.filter((step) => !lintSteps.has(step.name))).toEqual(
      strict.filter((step) => !lintSteps.has(step.name)),
    );
  });

  test('a step whose result depends on the lint level has another cache key at each level', () => {
    for (const ci of [false, true]) {
      const strict = cargoSteps({ ...PROJECT, ci, diff: 'pr.diff' });
      const lenient = cargoSteps({
        ...PROJECT,
        ci,
        diff: 'pr.diff',
        lint: 'warn',
      });
      const lenientKeys = new Map(
        lenient.map((step) => [step.name, stepKey(step)]),
      );
      const levelBound = strict.filter((step) => step.showOutput === false);
      expect(levelBound.map((step) => step.name).toSorted()).toEqual(
        ['clippy', `clippy:${WASM_TARGET}`, 'rustdoc'].toSorted(),
      );
      for (const step of levelBound)
        expect(stepKey(step)).not.toBe(lenientKeys.get(step.name));
    }
  });

  test('stepKey takes the command and the environment, in any key order', () => {
    const step = cargoSteps(PROJECT).find((entry) => entry.name === 'nextest');
    if (step === undefined) throw new Error('no nextest step');
    const reordered = {
      ...step,
      env: Object.fromEntries(Object.entries(step.env ?? {}).toReversed()),
    };
    expect(stepKey(reordered)).toBe(stepKey(step));
    expect(stepKey({ ...step, env: { ...step.env, TZ: 'CET' } })).not.toBe(
      stepKey(step),
    );
    expect(
      stepKey({ ...step, command: [...step.command, '--no-fail-fast'] }),
    ).not.toBe(stepKey(step));
  });

  test('clippy runs for the host and the component target with warnings as errors', () => {
    const clippy = cargoSteps(PROJECT).filter((step) =>
      step.name.startsWith('clippy'),
    );
    expect(clippy.map((step) => step.name)).toEqual([
      'clippy',
      `clippy:${WASM_TARGET}`,
    ]);
    for (const step of clippy)
      expect(
        step.env?.CARGO_ENCODED_RUSTFLAGS?.split('\u001F').slice(-2),
      ).toEqual(['-D', 'warnings']);
  });

  test('every step that builds takes the whole workspace', () => {
    const building = cargoSteps({ ...PROJECT, ci: true }).filter((step) =>
      [
        'clippy',
        `clippy:${WASM_TARGET}`,
        'nextest',
        'doctest',
        'rustdoc',
        'llvm-cov',
      ].includes(step.name),
    );
    expect(building).toHaveLength(6);
    for (const step of building) expect(step.command).toContain('--workspace');
  });

  test('at both levels clippy forbids every stable deny-by-default lint and the lints the shape denies, through CARGO_ENCODED_RUSTFLAGS, which a build script cannot replace; the set is in the key', () => {
    const flagged = (step: Step, flag: string): string[] => {
      const args = step.env?.CARGO_ENCODED_RUSTFLAGS?.split('\u001F') ?? [];
      return args.flatMap((arg, index) =>
        args[index - 1] === flag ? [arg] : [],
      );
    };
    for (const lint of ['error', 'warn'] as const) {
      const steps = cargoSteps({ ...PROJECT, lint });
      const host = steps.find((step) => step.name === 'clippy');
      const wasm = steps.find((step) => step.name === `clippy:${WASM_TARGET}`);
      if (host === undefined || wasm === undefined)
        throw new Error('no clippy');
      for (const step of [host, wasm]) {
        expect(step.command).not.toContain('--');
        expect(stepKey(step)).toContain('clippy::eq_op');
      }
      const forbidden = flagged(host, '-F');
      expect(forbidden).toEqual([...FORBIDDEN_LINTS]);
      expect(forbidden).toContain('clippy::eq_op');
      expect(forbidden).toContain('arithmetic_overflow');
      expect(forbidden).toContain('clippy::allow_attributes');
      expect(forbidden).not.toContain('unsafe_code');
      expect(forbidden).not.toContain('clippy::disallowed_types');
      expect(forbidden).not.toContain('test_unstable_lint');
      // serde's derives allow it in the code they write.
      expect(forbidden).not.toContain('clippy::useless_attribute');
      // wit-bindgen's bindings allow clippy::all: the wasm step denies Clippy's.
      expect(flagged(wasm, '-F')).toEqual(
        FORBIDDEN_LINTS.filter((name) => !name.startsWith('clippy::')),
      );
      expect(flagged(wasm, '-D')).toEqual([
        ...FORBIDDEN_LINTS.filter((name) => name.startsWith('clippy::')),
        ...(lint === 'error' ? ['warnings'] : []),
      ]);
    }
  });

  test("the shape's denied lints are forbidden, all but unsafe_code and the disallowed lists, which one module may expect", async () => {
    const manifest = Bun.TOML.parse(
      await readFile(join(SHAPE_PROJECT, 'Cargo.toml.tmpl'), 'utf8'),
    ) as { workspace: { lints: Record<string, Record<string, unknown>> } };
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
    for (const lint of SHAPE_DENIED_EXPECTED)
      expect(FORBIDDEN_LINTS).not.toContain(lint);
  });

  test('a component is read where cargo builds it, also when the target directory moved', () => {
    const artifacts = [
      {
        path: 'target/wasm32-wasip2/release/app.wasm',
        maxBytes: 1000,
        interfaceSnapshot: 'wit/app.snapshot.wit',
      },
    ];
    const moved = cargoSteps({
      ...PROJECT,
      artifacts,
      buildDir: '../../shared/target',
    }).filter((step) => step.gates.includes('artifact'));
    expect(moved.map((step) => step.name)).toEqual([
      'component:target/wasm32-wasip2/release/app.wasm',
      'validate:target/wasm32-wasip2/release/app.wasm',
      'wit:target/wasm32-wasip2/release/app.wasm',
    ]);
    const built = '../../shared/target/wasm32-wasip2/release/app.wasm';
    expect(moved[0]?.sizeBudget?.path).toBe(built);
    expect(moved[1]?.command).toEqual(['wasm-tools', 'validate', built]);
    expect(moved[2]?.command.at(-1)).toBe(built);
    expect(moved[2]?.stdoutEquals).toBe('wit/app.snapshot.wit');
    const same = cargoSteps({ ...PROJECT, artifacts, buildDir: 'target' });
    expect(
      same.find((step) => step.sizeBudget !== undefined)?.sizeBudget?.path,
    ).toBe('target/wasm32-wasip2/release/app.wasm');
  });

  test('the steps that build share one lane; fmt, machete and deny run beside it', () => {
    const steps = cargoSteps(PROJECT);
    const free = steps
      .filter((step) => step.lane === undefined)
      .map((step) => step.name);
    expect(free).toEqual(['rustfmt', 'machete', 'deny']);
    expect(
      new Set(
        steps.flatMap((step) => (step.lane === undefined ? [] : [step.lane])),
      ).size,
    ).toBe(1);
  });

  test('a component is built within its budget, validated and its interface compared when a snapshot is named', () => {
    const steps = cargoSteps({
      ...PROJECT,
      artifacts: [
        { path: 'target/wasm32-wasip2/release/app.wasm', maxBytes: 2_000_000 },
        {
          path: 'target/wasm32-wasip2/release/other.wasm',
          maxBytes: 1000,
          interfaceSnapshot: 'wit/component.snapshot.wit',
        },
      ],
    }).filter((step) => step.gates.includes('artifact'));
    expect(steps.map((step) => step.name)).toEqual([
      'component:target/wasm32-wasip2/release/app.wasm',
      'validate:target/wasm32-wasip2/release/app.wasm',
      'component:target/wasm32-wasip2/release/other.wasm',
      'validate:target/wasm32-wasip2/release/other.wasm',
      'wit:target/wasm32-wasip2/release/other.wasm',
    ]);
    expect(steps[0]?.sizeBudget).toEqual({
      path: 'target/wasm32-wasip2/release/app.wasm',
      maxBytes: 2_000_000,
    });
    expect(steps[4]?.stdoutEquals).toBe('wit/component.snapshot.wit');
  });

  test('coverage is a CI step; mutation runs only on a diff', () => {
    const ci = (diff?: string): string[] =>
      cargoSteps({ ...PROJECT, ...(diff === undefined ? {} : { diff }) })
        .filter((step) => step.when === 'ci')
        .map((step) => step.name);
    expect(ci()).toEqual(['llvm-cov']);
    expect(ci('pr.diff')).toEqual(['llvm-cov', 'mutants']);
  });

  test('nextest uses the ci profile in CI', () => {
    const profile = (ci: boolean): string | undefined => {
      const command = cargoSteps({ ...PROJECT, ci }).find(
        (step) => step.name === 'nextest',
      )?.command;
      return command?.[command.indexOf('--profile') + 1];
    };
    expect(profile(false)).toBe('default');
    expect(profile(true)).toBe('ci');
  });
});

describe('effectiveLint', () => {
  test("the repo's level, except that an agent's run is always error", () => {
    expect(effectiveLint('warn', {})).toBe('warn');
    expect(effectiveLint('error', {})).toBe('error');
    expect(effectiveLint('warn', { CLAUDECODE: '1' })).toBe('error');
    expect(effectiveLint('warn', { LOOPFACTORY_AGENT: '1' })).toBe('error');
    expect(effectiveLint('warn', { CLAUDECODE: '0' })).toBe('warn');
  });
});

describe('toolchainsAt', () => {
  test('finds cargo by its Cargo.toml and nothing in an empty directory', async () => {
    const dir = await testTempDir('toolchains-');
    try {
      expect(toolchainsAt(dir)).toEqual([]);
      await writeFile(join(dir, 'Cargo.toml'), '[package]\n');
      expect(toolchainsAt(dir)).toEqual([cargo]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('the rust-wasm shape and the cargo module agree', () => {
  test('the shape names the toolchain, and holds its marker and every config it lists', async () => {
    expect(shapeDefinition('rust-wasm').toolchains).toEqual(['cargo', 'bun']);
    expect(toolchainById('cargo')).toBe(cargo);
    await readFile(join(SHAPE_PROJECT, 'Cargo.toml.tmpl'), 'utf8');
    for (const config of [...cargo.configs, ...(cargo.memberConfigs ?? [])])
      expect(await shapeFile('rust-wasm', config, 'app')).toBeString();
  });

  test('Cargo.toml denies #[allow] at every level, so a deny-by-default lint is loosened only by #[expect] with a reason', async () => {
    const manifest = await readFile(
      join(SHAPE_PROJECT, 'Cargo.toml.tmpl'),
      'utf8',
    );
    expect(manifest).toContain('\nallow_attributes = "deny"\n');
    expect(manifest).toContain('\nallow_attributes_without_reason = "deny"\n');
    expect(manifest).not.toMatch(/^all = /mu);
  });

  test('deny.toml ships an empty build-script allow list, as an absent one allows every build script', async () => {
    const policy = (await shapeFile('rust-wasm', 'deny.toml', 'app')) ?? '';
    expect(policy).toMatch(/^allow-build-scripts = \[\]$/mu);
    for (const target of [
      WASM_TARGET,
      'x86_64-unknown-linux-gnu',
      'aarch64-unknown-linux-gnu',
      'aarch64-apple-darwin',
    ])
      expect(policy).toContain(`"${target}"`);
  });

  test('the shape pins the toolchain and nextest the module pins', async () => {
    const toolchain = await readFile(
      join(SHAPE_PROJECT, 'rust-toolchain.toml'),
      'utf8',
    );
    expect(toolchain).toContain(`channel = "${RUST_CHANNEL}"`);
    expect(toolchain).toContain(`"${WASM_TARGET}"`);
    const nextest = await readFile(
      join(SHAPE_PROJECT, '.config', 'nextest.toml'),
      'utf8',
    );
    const pinned = cargo.tools.find((tool) => tool.name === 'cargo-nextest');
    expect(nextest).toContain(`required = "${pinned?.version}"`);
  });
});
