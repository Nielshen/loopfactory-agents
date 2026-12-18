/**
 * The Rust toolchain (docs/guides/rust.md): Cargo with rustfmt,
 * clippy, cargo-nextest, cargo-deny, cargo-machete, wasm-tools,
 * cargo-llvm-cov and cargo-mutants, for the shape `rust-wasm`. Every cargo
 * call is `--locked`, and `--frozen` offline. Lints are warnings in
 * `Cargo.toml`; at the `error` level clippy and rustdoc run with
 * `-D warnings` (in clippy's arguments and in `RUSTDOCFLAGS`, both part of
 * `stepKey`), at `warn` they report and pass. rustc's and Clippy's
 * deny-by-default lints (Clippy's `correctness` group) fail in both, and
 * `Cargo.toml` denies `#[allow]` in both, so they cannot be silenced
 * without an `#[expect]` and its reason.
 *
 * The steps that build share cargo's `target/` lock, so they run in one
 * lane; fmt, machete and deny run beside it.
 */
import { join } from 'node:path';
import {
  ancestors,
  cargoConfigFiles,
  cargoLoosenings,
} from './cargo-loosened.ts';
import type {
  ArtifactBudget,
  PinnedTool,
  ProjectContext,
  Step,
  Toolchain,
} from './toolchain.ts';

/** The Rust release of `shapes/rust-wasm/project/rust-toolchain.toml`. */
export const RUST_CHANNEL = '1.100.1';
/** The component target. */
export const WASM_TARGET = 'wasm32-wasip2';
const TARGET_LANE = 'cargo-target';
/** The files clippy and rustfmt also look for in every directory above the project. */
const TOOL_CONFIGS = [
  'clippy.toml',
  '.clippy.toml',
  'rustfmt.toml',
  '.rustfmt.toml',
];

export const cargo: Toolchain = {
  id: 'cargo',
  markers: ['Cargo.toml'],
  affects: [
    '**/*.rs',
    '**/Cargo.toml',
    'Cargo.lock',
    'rust-toolchain.toml',
    'rust-toolchain',
    '**/rustfmt.toml',
    '**/.rustfmt.toml',
    '**/clippy.toml',
    '**/.clippy.toml',
    'deny.toml',
    '.cargo/**',
    '.config/nextest.toml',
    'wit/**',
  ],
  configs: [
    'rust-toolchain.toml',
    'rustfmt.toml',
    'clippy.toml',
    'deny.toml',
    '.config/nextest.toml',
  ],
  narrowable: {
    'deny.toml': ['licenses.allow', 'sources.allow-registry'],
    'clippy.toml': ['doc-valid-idents'],
  },
  strays: [
    '**/.clippy.toml',
    '**/clippy.toml',
    '**/.rustfmt.toml',
    '**/rustfmt.toml',
    'rust-toolchain',
  ],
  loosenings: cargoLoosenings,
  keyInputs: {
    env: (name) => /^(?:CARGO|RUST|CLIPPY)/u.test(name),
    commands: [
      ['rustc', '-Vv'],
      ['cargo', '-V'],
      ['cargo', 'clippy', '-V'],
      ['rustfmt', '--version'],
      ['rustdoc', '--version'],
    ],
    files: (dir, env) => [
      ...cargoConfigFiles(dir, env, true),
      ...ancestors(dir).flatMap((at) =>
        TOOL_CONFIGS.map((name) => join(at, name)),
      ),
    ],
  },
  tools: [
    tool('cargo-nextest', '0.9.154', ['cargo', 'nextest', '--version']),
    tool('cargo-deny', '0.22.3', ['cargo', 'deny', '--version']),
    tool('cargo-machete', '0.10.1', ['cargo', 'machete', '--version']),
    tool('wasm-tools', '1.264.0', ['wasm-tools', '--version']),
    tool('cargo-llvm-cov', '0.9.4', ['cargo', 'llvm-cov', '--version']),
    tool('cargo-mutants', '27.1.0', ['cargo', 'mutants', '--version']),
  ],
  steps: cargoSteps,
  fixes: () => [
    {
      name: 'rustfmt',
      gates: ['format'],
      command: ['cargo', 'fmt'],
      cacheable: false,
      when: 'check',
    },
  ],
};

/** Every gate's steps for one Cargo project. */
export function cargoSteps(project: ProjectContext): Step[] {
  const lock = project.offline ? '--frozen' : '--locked';
  const strict = project.lint === 'error';
  const denyWarnings = strict ? ['--', '-D', 'warnings'] : [];
  return [
    {
      name: 'rustfmt',
      gates: ['format'],
      command: ['cargo', 'fmt', '--check'],
      cacheable: true,
      when: 'check',
    },
    {
      name: 'clippy',
      gates: ['lint', 'build'],
      command: ['cargo', 'clippy', lock, '--all-targets', ...denyWarnings],
      lane: TARGET_LANE,
      cacheable: true,
      when: 'check',
      showOutput: !strict,
    },
    {
      name: `clippy:${WASM_TARGET}`,
      gates: ['lint', 'build'],
      command: [
        'cargo',
        'clippy',
        lock,
        '--target',
        WASM_TARGET,
        ...denyWarnings,
      ],
      lane: TARGET_LANE,
      cacheable: true,
      when: 'check',
      showOutput: !strict,
    },
    ...testSteps(project, lock),
    {
      name: 'rustdoc',
      gates: ['docs'],
      command: ['cargo', 'doc', lock, '--no-deps'],
      ...(strict ? { env: { RUSTDOCFLAGS: '-D warnings' } } : {}),
      lane: TARGET_LANE,
      cacheable: true,
      when: 'check',
      showOutput: !strict,
    },
    {
      name: 'machete',
      gates: ['unused'],
      command: ['cargo', 'machete'],
      cacheable: true,
      when: 'check',
    },
    {
      name: 'deny',
      gates: ['advisories', 'licences', 'sources'],
      command: [
        'cargo',
        'deny',
        lock,
        ...(project.offline ? ['--offline'] : []),
        'check',
      ],
      cacheable: false,
      when: 'check',
    },
    ...project.artifacts.flatMap((artifact) => artifactSteps(artifact, lock)),
    ...ciSteps(project, lock),
  ];
}

/** nextest, then the doc tests nextest does not run. */
function testSteps(project: ProjectContext, lock: string): Step[] {
  const env = { TZ: 'UTC', CI: 'true', PROPTEST_CASES: '256' };
  return [
    {
      name: 'nextest',
      gates: ['test'],
      command: [
        'cargo',
        'nextest',
        'run',
        lock,
        '--profile',
        project.ci ? 'ci' : 'default',
      ],
      env,
      lane: TARGET_LANE,
      cacheable: true,
      when: 'check',
    },
    {
      name: 'doctest',
      gates: ['test'],
      command: ['cargo', 'test', lock, '--doc'],
      env,
      lane: TARGET_LANE,
      cacheable: true,
      when: 'check',
    },
  ];
}

/** The release component: build within its budget, validate, compare its interface. */
function artifactSteps(artifact: ArtifactBudget, lock: string): Step[] {
  const snapshot = artifact.interfaceSnapshot;
  return [
    {
      name: `component:${artifact.path}`,
      gates: ['artifact'],
      command: ['cargo', 'build', lock, '--release', '--target', WASM_TARGET],
      lane: TARGET_LANE,
      cacheable: true,
      when: 'check',
      sizeBudget: { path: artifact.path, maxBytes: artifact.maxBytes },
    },
    {
      name: `validate:${artifact.path}`,
      gates: ['artifact'],
      command: ['wasm-tools', 'validate', artifact.path],
      lane: TARGET_LANE,
      cacheable: true,
      when: 'check',
    },
    ...(snapshot === undefined
      ? []
      : [
          {
            name: `wit:${artifact.path}`,
            gates: ['artifact'] as const,
            command: ['wasm-tools', 'component', 'wit', artifact.path],
            lane: TARGET_LANE,
            cacheable: true,
            when: 'check' as const,
            stdoutEquals: snapshot,
          },
        ]),
  ];
}

/** Coverage always in CI; mutation on the change's diff when there is one. */
function ciSteps(project: ProjectContext, lock: string): Step[] {
  const coverage: Step = {
    name: 'llvm-cov',
    gates: ['coverage'],
    command: ['cargo', 'llvm-cov', 'nextest', lock],
    lane: TARGET_LANE,
    cacheable: true,
    when: 'ci',
  };
  if (project.diff === undefined) return [coverage];
  return [
    coverage,
    {
      name: 'mutants',
      gates: ['mutation'],
      command: [
        'cargo',
        'mutants',
        '--in-diff',
        project.diff,
        '--test-tool',
        'nextest',
        '--cap-lints=true',
      ],
      lane: TARGET_LANE,
      cacheable: true,
      when: 'ci',
    },
  ];
}

/** A tool pinned by version; its hashes come when it enters the mirror. */
function tool(
  name: string,
  version: string,
  versionCommand: readonly string[],
): PinnedTool {
  return { name, version, versionCommand, sha256: {} };
}
