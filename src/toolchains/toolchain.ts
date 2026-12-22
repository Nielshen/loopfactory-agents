/**
 * The language-agnostic quality contract (docs/decisions/0013-language-quality-contract.md,
 * accepted): the gates every language provides, and the one interface a
 * language module implements. A language is a shape (`shapes/<name>/`, its
 * config files) plus one module here; `check`, `affected` and the CLI stay
 * free of language knowledge.
 *
 * A module is data and pure functions: which files mark a project of it,
 * which files can change a result, which configs its shape writes, which
 * tool binaries it needs, and the steps of each gate for one project. The
 * caller runs the steps, caches them and reports them.
 *
 * Strictness is the repo's `check.lint` (`error` or `warn`): only a
 * linter's style, pedantic and restriction findings follow it; everything
 * else fails in both. An agent's run is always `error` (`effectiveLint`).
 *
 * Not wired into `check` yet (docs/plan/build/step-22-toolchains.md); the
 * Bun toolchain moves behind this interface in the same step.
 */
import type { LintLevel } from '../harness-config.ts';

/** Gates every language must provide; `check` is red for a project without one. */
const REQUIRED_GATES = [
  'format',
  'lint',
  'build',
  'test',
  'unused',
  'advisories',
  'licences',
  'sources',
] as const;

/** Gates a language provides where its tools allow; CI runs them, a local check may not. */
const OPTIONAL_GATES = ['docs', 'coverage', 'mutation', 'artifact'] as const;

/**
 * The lint level a run uses: the repo's, except that a coding agent's run is
 * always `error`, so agents leave no warning behind in a `warn` repo either.
 * Claude Code sets `CLAUDECODE=1` in the shells it starts; `LOOPFACTORY_AGENT=1`
 * does the same for another agent.
 */
export function effectiveLint(
  configured: LintLevel,
  env: Readonly<Record<string, string | undefined>>,
): LintLevel {
  const agent = env.CLAUDECODE === '1' || env.LOOPFACTORY_AGENT === '1';
  return agent ? 'error' : configured;
}

/**
 * What a cached pass is keyed on besides the files git sees: the command and
 * its environment. Every input that changes a step's result, such as the
 * effective lint level, must show in one of them, so a pass at `warn` is
 * never reused for a run at `error`.
 */
export function stepKey(step: Step): string {
  const env = Object.entries(step.env ?? {}).toSorted(([left], [right]) =>
    left < right ? -1 : 1,
  );
  return JSON.stringify([step.command, env]);
}

/** The required gates no step of `toolchain` covers for `project`. */
export function missingGates(
  toolchain: Toolchain,
  project: ProjectContext,
): RequiredGate[] {
  const covered = new Set(
    toolchain.steps(project).flatMap((step) => step.gates),
  );
  return REQUIRED_GATES.filter((gate) => !covered.has(gate));
}

export interface Toolchain {
  /** The name a shape gives in `toolchain`, e.g. `cargo`. */
  readonly id: ToolchainId;
  /** Project-relative files whose presence marks a project of this toolchain. */
  readonly markers: readonly string[];
  /** Project-relative globs whose change can change a result (`check --changed`). */
  readonly affects: readonly string[];
  /** Project-relative config files the shape writes and a drift rule compares. */
  readonly configs: readonly string[];
  /**
   * Per config file, the dotted keys of lists a product may shorten, which
   * is stricter (fewer allowed licences); the `toolchain-config` rule takes
   * a subset of the shape's list there.
   */
  readonly narrowable?: Readonly<Record<string, readonly string[]>>;
  /**
   * Per config file, the dotted keys of lists a product may lengthen, which
   * is stricter (one more banned crate or disallowed method); the
   * `toolchain-config` rule takes a superset of the shape's list there, so
   * the shape's entries stay.
   */
  readonly extendable?: Readonly<Record<string, readonly string[]>>;
  /**
   * Project-relative config files of a workspace member the shape renders
   * (`crates/domain/clippy.toml`). Required, as the shape has it, when the
   * project holds that member (its directory has a manifest of `markers`);
   * a project without the member needs none.
   */
  readonly memberConfigs?: readonly string[];
  /**
   * Project-relative globs of files the tools would read beside or instead
   * of `configs` (another spelling, a nested copy). The configuration is a
   * closed set the shape owns, so the `toolchain-config` rule reports any
   * match that is not itself one of `configs`.
   */
  readonly strays?: readonly string[];
  /** How the `loosened` rule finds this language's loosenings in a project. */
  readonly loosenings?: LooseningScan;
  /**
   * What a cached pass also depends on, beyond the files git sees and the
   * step's command and environment (`stepKey`): the inherited environment
   * the tools read, the versions of the toolchain and tools in use, and
   * config files outside the repo.
   */
  readonly keyInputs?: KeyInputs;
  /**
   * The project-relative directory every artifact of `harness.config.ts`
   * must lie under (cargo: `target`), so the artifact steps check what the
   * build wrote and not a committed file; the `toolchain-config` rule
   * reports any other.
   */
  readonly artifactRoot?: string;
  /**
   * The absolute directory the toolchain builds into for the project in
   * `dir`, for a project with artifacts: a moved build directory (cargo's
   * `CARGO_TARGET_DIR`, `build.target-dir`) must not leave the artifact
   * steps reading a stale file. Undefined when it cannot tell.
   */
  readonly buildDir?: (
    dir: string,
    env: Readonly<Record<string, string | undefined>>,
  ) => Promise<string | undefined>;
  /** The tool binaries beside the toolchain itself, each at an exact version. */
  readonly tools: readonly PinnedTool[];
  /** Every step of every gate for one project, in the order they run within a lane. */
  readonly steps: (project: ProjectContext) => readonly Step[];
  /** The steps of `check --fix`: formatting and lint fixes. */
  readonly fixes: (project: ProjectContext) => readonly Step[];
}

interface KeyInputs {
  /** The inherited environment variables that change a result. */
  readonly env: (name: string) => boolean;
  /** Commands run once per run in the project, whose output is keyed (versions). */
  readonly commands: readonly (readonly string[])[];
  /** Absolute paths of files outside git's view whose content is keyed. */
  readonly files: (
    dir: string,
    env: Readonly<Record<string, string | undefined>>,
  ) => readonly string[];
}

export interface LooseningScan {
  /** Project-relative globs of the files the scan reads. */
  readonly files: readonly string[];
  /** Absolute paths of files outside the project the scan also reads (a missing one is skipped). */
  readonly outside?: (
    dir: string,
    env: Readonly<Record<string, string | undefined>>,
  ) => readonly string[];
  /**
   * Pure: the project's files (by project-relative path, the outside ones by
   * absolute path), the shape's rendered files of the same globs (empty for
   * a project without a shape), with the shape's `allowed/` files (a
   * project may hold one as it is, such as a build script) under
   * `allowed/…`, and the environment. Notices list a
   * loosening with its reason; findings are loosenings the language does
   * not allow.
   */
  readonly scan: (
    files: ReadonlyMap<string, string>,
    shape: ReadonlyMap<string, string>,
    env: Readonly<Record<string, string | undefined>>,
  ) => {
    readonly notices: readonly string[];
    readonly findings: readonly LooseningFinding[];
  };
}

export interface LooseningFinding {
  /** Project-relative. */
  readonly file: string;
  readonly line?: number;
  readonly message: string;
}

export interface ProjectContext {
  /** Repo-relative directory of the project; steps run there. */
  readonly path: string;
  /** No network: dependencies, databases and tools are already local. */
  readonly offline: boolean;
  /** The run is CI's: CI-only gates run and reports are written. */
  readonly ci: boolean;
  /** The effective lint level of this run (`effectiveLint`). */
  readonly lint: LintLevel;
  /** Built artifacts to check, from `harness.config.ts`. */
  readonly artifacts: readonly ArtifactBudget[];
  /** A diff file of the change, for gates that look only at changed code. */
  readonly diff?: string;
  /**
   * Project-relative directory the toolchain builds into, as the toolchain
   * itself reports it (`buildDir`); left out when it cannot tell. An
   * artifact path under the default directory is read from here.
   */
  readonly buildDir?: string;
  /**
   * Project-relative directory of a Bun project the build embeds (a wasm
   * app's `web/`, from its shape): its `build` script runs before the
   * toolchain's build steps.
   */
  readonly web?: string;
}

export interface ArtifactBudget {
  /** Project-relative path of the built file. */
  readonly path: string;
  /** Largest allowed size in bytes. */
  readonly maxBytes: number;
  /** Project-relative file the artifact's printed interface must equal. */
  readonly interfaceSnapshot?: string;
}

export interface Step {
  /** The name in the report, unique within the toolchain, e.g. `clippy:wasm32-wasip2`. */
  readonly name: string;
  /** The gates a pass of this step satisfies. */
  readonly gates: readonly Gate[];
  readonly command: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Steps of one lane run one after another, as they share a lock (cargo's
   * `target/`); steps without a lane run side by side.
   */
  readonly lane?: string;
  /**
   * A pass is cached on the files git sees plus `stepKey` (the command and
   * its environment); false when the result depends on more (an advisory
   * database, the clock).
   */
  readonly cacheable: boolean;
  /** `check`: every run; `ci`: CI and on request only. */
  readonly when: 'check' | 'ci';
  /** Print the output of a pass too: the findings a `warn` run reports without failing. */
  readonly showOutput?: boolean;
  /** The step's stdout must equal this project-relative file (an interface snapshot). */
  readonly stdoutEquals?: string;
  /** After a pass, this project-relative file must exist and be at most this many bytes. */
  readonly sizeBudget?: { readonly path: string; readonly maxBytes: number };
  /** Killed after this long; default 30 minutes, so a hung tool cannot hold `check`. */
  readonly timeoutMs?: number;
}

export interface PinnedTool {
  readonly name: string;
  readonly version: string;
  /** Prints the version, which must contain `version`. */
  readonly versionCommand: readonly string[];
  /**
   * The SHA-256 of the binary per platform, taken when it enters the
   * product's mirror; empty until then (step 22).
   */
  readonly sha256: Readonly<Record<string, string>>;
}

/** The toolchains a shape can name; `bun` is described by `check` itself until step 22 moves it here. */
export type ToolchainId = 'bun' | 'cargo' | 'rust-native';

export type Gate = RequiredGate | OptionalGate;

type RequiredGate = (typeof REQUIRED_GATES)[number];

type OptionalGate = (typeof OPTIONAL_GATES)[number];
