/**
 * The Rust toolchains (docs/guides/rust.md): Cargo with rustfmt, clippy,
 * cargo-nextest, cargo-deny, cargo-machete, cargo-llvm-cov and
 * cargo-mutants, for `rust-native` (native x86_64 binaries, ADR 0028) and
 * `rust-wasm` (plus `wasm32-wasip2` and `wasm-tools`). Every cargo call is
 * `--locked`, and `--frozen` offline. Lints are warnings in `Cargo.toml`;
 * at the `error` level clippy and rustdoc run with `-D warnings`, at `warn`
 * they report and pass. At both levels clippy runs with `-F` for
 * `FORBIDDEN_LINTS` (rustc's and Clippy's deny-by-default lints and the
 * lints the shape denies), so rustc refuses any `allow`, `warn` or `expect`
 * of them (E0453), however it is spelled or built; the `loosened` rule only
 * lists the remaining loosenings with their reasons. Clippy gets these
 * flags as `CARGO_ENCODED_RUSTFLAGS`, not after `--`: those arguments
 * travel in `CLIPPY_ARGS`, which a build script can replace
 * (`cargo::rustc-env=CLIPPY_ARGS=`); the flags are part of `stepKey`, as
 * are rustdoc's `RUSTDOCFLAGS`. With `--target`, cargo does not give these
 * flags to host units (build scripts, proc macros), so the wasm step does
 * not forbid there; the host step, which always runs with it, does, and
 * build scripts are a closed set (`cargo-workspace.ts`). The wasm step
 * denies the Clippy lints of the set instead of forbidding them:
 * wit-bindgen's `generate!` writes `#[allow(clippy::all)]` into the
 * bindings, which no forbidden Clippy lint survives (E0453), and the
 * bindings compile for `wasm32` only (`host.rs`). The host step forbids
 * them for every other line; rustc's lints stay forbidden in both. Every
 * step that builds takes `--workspace`, so no member is left out, and so
 * does `cargo deny`: under a root package it would otherwise check only
 * that package's graph, and a member nothing depends on would pass its
 * bans, licences and sources unseen.
 *
 * The steps that build share cargo's `target/` lock, so they run in one
 * lane; fmt, machete and deny run beside it. A project that embeds a Bun
 * project (`web`, a wasm app's frontend) builds it first in that lane, as
 * its `build.rs` embeds `web/dist`; the build is never cached, since
 * `web/dist` is ignored by git and a cached pass would not bring it back.
 */
import { join } from 'node:path';
import { exec, isRecord } from '../check/shared.ts';
import { FORBIDDEN_LINTS } from './cargo-lints.ts';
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

/** The Rust release of `shapes/rust-wasm/project/rust-toolchain.toml` and `shapes/rust-native/project/rust-toolchain.toml`. */
export const RUST_CHANNEL = '1.100.1';
/** The component target. */
export const WASM_TARGET = 'wasm32-wasip2';
const TARGET_LANE = 'cargo-target';
/** Cargo's target directory when nothing moves it. */
const DEFAULT_TARGET = 'target';
/** What separates the flags of `CARGO_ENCODED_RUSTFLAGS`. */
const UNIT_SEPARATOR = '\u001F';
/** The files clippy and rustfmt also look for in every directory above the project. */
const TOOL_CONFIGS = [
  'clippy.toml',
  '.clippy.toml',
  'rustfmt.toml',
  '.rustfmt.toml',
];

/** The `clippy.toml` lists of the architecture's rules, which a product may lengthen. */
const DISALLOWED_LISTS = [
  'disallowed-methods',
  'disallowed-types',
  'disallowed-macros',
];
/**
 * The workspace members with lists of their own (`HashMap` in `domain` and
 * `api`, `Rc` in `kit`). Clippy reads the `clippy.toml` nearest to a
 * crate's manifest and merges nothing, so each repeats the root's settings.
 */
const MEMBER_CLIPPY = ['domain', 'api', 'kit'].map(
  (crate) => `crates/${crate}/clippy.toml`,
);

/** Project-relative globs that affect every Cargo project, native or wasm. */
const COMMON_AFFECTS: readonly string[] = [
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
];

/** Tools shared by native and wasm Cargo projects. */
const COMMON_TOOLS: readonly PinnedTool[] = [
  tool('cargo-nextest', '0.9.154', ['cargo', 'nextest', '--version']),
  tool('cargo-deny', '0.22.3', ['cargo', 'deny', '--version']),
  tool('cargo-machete', '0.10.1', ['cargo', 'machete', '--version']),
  tool('cargo-llvm-cov', '0.9.4', ['cargo', 'llvm-cov', '--version']),
  tool('cargo-mutants', '27.1.0', ['cargo', 'mutants', '--version']),
];

/** The Cargo fields shared between the wasm (`cargo`) and native (`rust-native`) toolchains. */
const CARGO_SHARED: Omit<Toolchain, 'id' | 'affects' | 'tools' | 'steps'> = {
  markers: ['Cargo.toml'],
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
  extendable: {
    'deny.toml': ['bans.deny'],
    'clippy.toml': DISALLOWED_LISTS,
  },
  memberConfigs: MEMBER_CLIPPY,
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
  buildDir: async (dir, env) => {
    const metadata = await exec(
      ['cargo', 'metadata', '--format-version', '1', '--no-deps'],
      { cwd: dir, env, timeoutMs: 60_000 },
    );
    if (metadata.code !== 0) return undefined;
    try {
      const parsed: unknown = JSON.parse(metadata.stdout);
      return isRecord(parsed) && typeof parsed.target_directory === 'string'
        ? parsed.target_directory
        : undefined;
    } catch {
      return undefined;
    }
  },
  artifactRoot: DEFAULT_TARGET,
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

export const cargo: Toolchain = {
  ...CARGO_SHARED,
  id: 'cargo',
  affects: [
    ...COMMON_AFFECTS,
    'wit/**',
    // The component embeds the web build (`ProjectContext.web`).
    'web/**',
  ],
  tools: [
    ...COMMON_TOOLS.slice(0, 3),
    tool('wasm-tools', '1.264.0', ['wasm-tools', '--version']),
    ...COMMON_TOOLS.slice(3),
  ],
  steps: cargoSteps,
};

/** Native Rust toolchain (`rust-native`, ADR 0028): standard Cargo checks without wasm targets or `wasm-tools`. */
export const rustNative: Toolchain = {
  ...CARGO_SHARED,
  id: 'rust-native',
  affects: COMMON_AFFECTS,
  tools: COMMON_TOOLS,
  steps: rustNativeSteps,
};

/** Every gate's steps for one `rust-wasm` Cargo project. */
export function cargoSteps(project: ProjectContext): Step[] {
  const lock = project.offline ? '--frozen' : '--locked';
  const strict = project.lint === 'error';
  return [
    rustfmtStep(),
    ...webBuild(project),
    clippyHostStep(lock, strict),
    {
      name: `clippy:${WASM_TARGET}`,
      gates: ['lint', 'build'],
      command: [
        'cargo',
        'clippy',
        lock,
        '--workspace',
        '--target',
        WASM_TARGET,
      ],
      env: lintFlags(false, strict),
      lane: TARGET_LANE,
      cacheable: true,
      when: 'check',
      showOutput: !strict,
    },
    ...sharedPostClippySteps(project, lock, strict),
    ...project.artifacts.flatMap((artifact) =>
      artifactSteps(artifact, builtPath(artifact.path, project.buildDir), lock),
    ),
    ...ciSteps(project, lock),
  ];
}

/** Every gate's steps for one `rust-native` Cargo project (no wasm32 target, no wit/wasm-tools). */
export function rustNativeSteps(project: ProjectContext): Step[] {
  const lock = project.offline ? '--frozen' : '--locked';
  const strict = project.lint === 'error';
  return [
    rustfmtStep(),
    clippyHostStep(lock, strict),
    ...sharedPostClippySteps(project, lock, strict),
    ...project.artifacts.flatMap((artifact) =>
      nativeArtifactSteps(
        artifact,
        builtPath(artifact.path, project.buildDir),
        lock,
      ),
    ),
    ...ciSteps(project, lock),
  ];
}

function rustfmtStep(): Step {
  return {
    name: 'rustfmt',
    gates: ['format'],
    command: ['cargo', 'fmt', '--check'],
    cacheable: true,
    when: 'check',
  };
}

function clippyHostStep(lock: string, strict: boolean): Step {
  return {
    name: 'clippy',
    gates: ['lint', 'build'],
    command: ['cargo', 'clippy', lock, '--workspace', '--all-targets'],
    env: lintFlags(true, strict),
    lane: TARGET_LANE,
    cacheable: true,
    when: 'check',
    showOutput: !strict,
  };
}

function lintFlags(
  forbidClippy: boolean,
  strict: boolean,
): Record<string, string> {
  return {
    CARGO_ENCODED_RUSTFLAGS: [
      ...FORBIDDEN_LINTS.flatMap((lint) => [
        forbidClippy || !lint.startsWith('clippy::') ? '-F' : '-D',
        lint,
      ]),
      ...(strict ? ['-D', 'warnings'] : []),
    ].join(UNIT_SEPARATOR),
  };
}

function sharedPostClippySteps(
  project: ProjectContext,
  lock: string,
  strict: boolean,
): Step[] {
  return [
    ...testSteps(project, lock),
    {
      name: 'rustdoc',
      gates: ['docs'],
      command: ['cargo', 'doc', lock, '--workspace', '--no-deps'],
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
        '--workspace',
        'check',
        // The shape's bans name every crate that may carry the frame or
        // the bindings; a graph without one of them is no finding.
        '--allow',
        'unused-wrapper',
      ],
      cacheable: false,
      when: 'check',
    },
  ];
}

/**
 * The frontend build before every step that compiles the component, in the
 * same lane; none without a `web` project.
 */
function webBuild(project: ProjectContext): Step[] {
  if (project.web === undefined) return [];
  return [
    {
      name: 'web',
      gates: ['lint', 'build', 'test', 'artifact'],
      command: ['bun', 'run', '--cwd', project.web, 'build'],
      lane: TARGET_LANE,
      cacheable: false,
      when: 'check',
    },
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
        '--workspace',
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
      command: ['cargo', 'test', lock, '--workspace', '--doc'],
      env,
      lane: TARGET_LANE,
      cacheable: true,
      when: 'check',
    },
  ];
}

/**
 * Where cargo writes an artifact configured under `target/`: in the target
 * directory `cargo metadata` reports, which `CARGO_TARGET_DIR` or
 * `build.target-dir` may have moved.
 */
function builtPath(path: string, buildDir: string | undefined): string {
  const prefix = `${DEFAULT_TARGET}/`;
  return buildDir === undefined || !path.startsWith(prefix)
    ? path
    : join(buildDir, path.slice(prefix.length));
}

/** The release component: build within its budget, validate, compare its interface. */
function artifactSteps(
  artifact: ArtifactBudget,
  built: string,
  lock: string,
): Step[] {
  const snapshot = artifact.interfaceSnapshot;
  return [
    {
      name: `component:${artifact.path}`,
      gates: ['artifact'],
      command: ['cargo', 'build', lock, '--release', '--target', WASM_TARGET],
      lane: TARGET_LANE,
      cacheable: true,
      when: 'check',
      sizeBudget: { path: built, maxBytes: artifact.maxBytes },
    },
    {
      name: `validate:${artifact.path}`,
      gates: ['artifact'],
      command: ['wasm-tools', 'validate', built],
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
            command: ['wasm-tools', 'component', 'wit', built],
            lane: TARGET_LANE,
            cacheable: true,
            when: 'check' as const,
            stdoutEquals: snapshot,
          },
        ]),
  ];
}

/** The native release binary: build within its budget, without wasm targets or `wasm-tools`. */
function nativeArtifactSteps(
  artifact: ArtifactBudget,
  built: string,
  lock: string,
): Step[] {
  return [
    {
      name: `binary:${artifact.path}`,
      gates: ['artifact'],
      command: ['cargo', 'build', lock, '--workspace', '--release'],
      lane: TARGET_LANE,
      cacheable: true,
      when: 'check',
      sizeBudget: { path: built, maxBytes: artifact.maxBytes },
    },
  ];
}

/** Coverage always in CI; mutation on the change's diff when there is one. */
function ciSteps(project: ProjectContext, lock: string): Step[] {
  const coverage: Step = {
    name: 'llvm-cov',
    gates: ['coverage'],
    command: ['cargo', 'llvm-cov', 'nextest', lock, '--workspace'],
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
