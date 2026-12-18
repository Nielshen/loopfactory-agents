/**
 * The parts of a repo's `harness.config.ts` that the stack, handoff and
 * `check --changed` tools read: `prBody`, `projects`, `agent`, `sweep`,
 * `trustedAccounts`, `private`, `publicFixtures`, `check`, `copies`,
 * `fileSize`, `generated`, `interfaces`, `rust` and `curated`.
 * The file's default export is a plain object; a missing file or key gives
 * the defaults, a key of the wrong shape is an error. Step 7 wraps the file
 * in `defineConfig`; this reader takes the same object.
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isGlob } from './check/copies.ts';
import type { CopyPair } from './check/copies.ts';
import type { CrateLayers } from './check/crate-layers.ts';
import { parseCuratedConfig } from './check/curated-deps.ts';
import type { CuratedConfig } from './check/curated-deps.ts';
import { DEFAULT_FILE_SIZE, isLanguage } from './check/file-size.ts';
import type { FileSizeLimits } from './check/file-size.ts';
import type { GeneratedTree } from './check/generated.ts';
import { INTERFACE_KINDS } from './check/interface-surface.ts';
import type { InterfaceKind } from './check/interface-surface.ts';
import type { InterfaceSnapshot } from './check/interfaces.ts';
import { isRecord } from './check/shared.ts';
import { DEFAULT_BODY_RULES } from './handoff/body-check.ts';
import type { BodyRules } from './handoff/body-check.ts';

const CONFIG_FILE = 'harness.config.ts';

export async function readHarnessConfig(root: string): Promise<HarnessConfig> {
  return parseHarnessConfig(await defaultExport(root));
}

/**
 * One top-level section of the file as it stands, for a tool that checks
 * its own section (`ratchets`, `mutation`, `architecture`, `issues`);
 * undefined when the file or the section is missing.
 */
export async function configSection(
  root: string,
  name: string,
): Promise<unknown> {
  const config = await defaultExport(root);
  if (config === undefined) return undefined;
  if (!isRecord(config))
    throw new Error(`${CONFIG_FILE} has no default export object`);
  return config[name];
}

async function defaultExport(root: string): Promise<unknown> {
  const path = join(root, CONFIG_FILE);
  if (!(await Bun.file(path).exists())) return undefined;
  const module: unknown = await import(pathToFileURL(path).href);
  return isRecord(module) ? module.default : undefined;
}

/** The config from a default export; throws on a key of the wrong shape. */
export function parseHarnessConfig(value: unknown): HarnessConfig {
  const config = isRecord(value) ? value : {};
  const check = parseCheck(config.check);
  const prBody = parseBodyRules(config.prBody);
  return {
    prBody: check.lint === 'warn' ? { ...prBody, lessons: 'warn' } : prBody,
    projects: parseProjects(config.projects),
    agent: parseAgent(config.agent),
    sweepDisposable: parseSweep(config.sweep),
    trustedAccounts: parseTrusted(config.trustedAccounts),
    allowInternalRanges: parsePrivate(config.private, config.product),
    publicFixtures: parsePublicFixtures(config.publicFixtures, config.product),
    check,
    copies: parseCopies(config.copies),
    fileSize: parseFileSize(config.fileSize),
    generated: parseGenerated(config.generated),
    interfaces: parseInterfaces(config.interfaces),
    rust: parseRust(config.rust),
    curated: parseCuratedConfig(config.curated),
  };
}

/** `rust`: the crate table of the `crate-layers` rule (`src/check/crate-layers.ts`); other keys are other rules'. */
function parseRust(value: unknown): RustConfig {
  if (value === undefined) return { layers: undefined };
  if (!isRecord(value)) throw configError('rust', 'an object');
  if (value.layers === undefined) return { layers: undefined };
  if (!isRecord(value.layers))
    throw configError('rust.layers', 'an object of crate rows');
  const layers: Record<string, { deps: string[]; pure: boolean }> = {};
  for (const [name, row] of Object.entries(value.layers)) {
    const where = `rust.layers.${name}`;
    if (!isRecord(row) || !isStringList(row.deps))
      throw configError(
        where,
        'an object with `deps` (the package names the crate may depend on) and an optional `pure`',
      );
    const pure = row.pure ?? false;
    if (typeof pure !== 'boolean')
      throw configError(`${where}.pure`, 'true or false');
    layers[name] = { deps: row.deps, pure };
  }
  return { layers };
}

/** `fileSize`: the most lines a file of a language may hold (`src/check/file-size.ts`); the defaults fill the rest. */
function parseFileSize(value: unknown): FileSizeLimits {
  if (value === undefined) return DEFAULT_FILE_SIZE;
  if (!isRecord(value)) throw configError('fileSize', 'an object');
  const limits = { ...DEFAULT_FILE_SIZE };
  for (const [language, limit] of Object.entries(value)) {
    if (!isLanguage(language))
      throw configError(
        `fileSize.${language}`,
        `left out: the rule knows ${Object.keys(DEFAULT_FILE_SIZE).join(', ')}`,
      );
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1)
      throw configError(`fileSize.${language}`, 'a whole number above 0');
    limits[language] = limit;
  }
  return limits;
}

const MAX_TEST_SHARDS = 16;

/** `check`: how CI splits the tests, whether they run in parallel, and the test inputs. */
function parseCheck(value: unknown): CheckConfig {
  if (value === undefined) return DEFAULT_CHECK;
  if (!isRecord(value)) throw configError('check', 'an object');
  const shards = value.testShards ?? DEFAULT_CHECK.testShards;
  if (
    typeof shards !== 'number' ||
    !Number.isInteger(shards) ||
    shards < 1 ||
    shards > MAX_TEST_SHARDS
  )
    throw configError(
      'check.testShards',
      `a whole number from 1 to ${MAX_TEST_SHARDS}`,
    );
  const parallel = value.parallelTests ?? DEFAULT_CHECK.parallelTests;
  if (typeof parallel !== 'boolean')
    throw configError('check.parallelTests', 'true or false');
  const inputs = value.testInputs ?? [];
  if (!Array.isArray(inputs)) throw configError('check.testInputs', 'a list');
  const testInputs = inputs.map((entry: unknown, index) => {
    const where = `check.testInputs[${index}]`;
    if (
      !isRecord(entry) ||
      !isStringList(entry.tests) ||
      !isStringList(entry.paths) ||
      entry.tests.length === 0
    )
      throw configError(
        where,
        'an object with `tests` and `paths` (lists of globs)',
      );
    return { tests: entry.tests, paths: entry.paths };
  });
  const lint = value.lint ?? DEFAULT_CHECK.lint;
  if (lint !== 'error' && lint !== 'warn')
    throw configError('check.lint', "'error' or 'warn'");
  return { testShards: shards, parallelTests: parallel, testInputs, lint };
}

export const DEFAULT_CHECK: CheckConfig = {
  testShards: 1,
  parallelTests: true,
  testInputs: [],
  lint: 'error',
};

/** `private.allowInternalRanges`; default on for a product whose data boundary is `internal`. */
function parsePrivate(value: unknown, product: unknown): boolean {
  if (value !== undefined && !isRecord(value))
    throw configError('private', 'an object');
  const allow = value?.allowInternalRanges;
  if (allow === undefined)
    return isRecord(product) && product.dataBoundary === 'internal';
  if (typeof allow !== 'boolean')
    throw configError('private.allowInternalRanges', 'true or false');
  return allow;
}

/** `copies`: the pairs of the `copies` rule (`src/check/copies.ts`). */
function parseCopies(value: unknown): readonly CopyPair[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw configError('copies', 'a list');
  return value.map((entry: unknown, index) => {
    const where = `copies[${index}]`;
    if (
      !isRecord(entry) ||
      !isRepoPath(entry.source) ||
      !isRepoPath(entry.copy) ||
      entry.source === entry.copy
    )
      throw configError(
        where,
        'an object with a `source` and another `copy` (repo-relative paths or globs)',
      );
    if (isGlob(entry.source) !== isGlob(entry.copy))
      throw configError(
        where,
        'a glob in both `source` and `copy`, or in neither',
      );
    const regions = entry.regions ?? false;
    if (typeof regions !== 'boolean')
      throw configError(`${where}.regions`, 'true or false');
    return { source: entry.source, copy: entry.copy, regions };
  });
}

const REGENERATE = ['never', 'changed', 'always'] as const;

/** `generated`: the trees of the `generated` rule (`src/check/generated.ts`). */
function parseGenerated(value: unknown): readonly GeneratedTree[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw configError('generated', 'a list');
  return value.map((entry: unknown, index) => {
    const where = `generated[${index}]`;
    if (
      !isRecord(entry) ||
      !isRepoPath(entry.path) ||
      !isStringList(entry.from) ||
      entry.from.length === 0 ||
      !entry.from.every((source) => isRepoPath(source)) ||
      !isStringList(entry.command) ||
      entry.command.length === 0
    )
      throw configError(
        where,
        'an object with a `path`, `from` (repo-relative paths or globs) and a `command` (a list of strings)',
      );
    const regenerate = entry.regenerate ?? 'never';
    if (!REGENERATE.some((mode) => mode === regenerate))
      throw configError(
        `${where}.regenerate`,
        "'never', 'changed' or 'always'",
      );
    if (entry.cwd !== undefined && !isRepoPath(entry.cwd))
      throw configError(`${where}.cwd`, 'a repo-relative directory');
    return {
      path: entry.path,
      from: entry.from,
      command: entry.command,
      ...(entry.cwd === undefined ? {} : { cwd: entry.cwd }),
      regenerate: REGENERATE.find((mode) => mode === regenerate) ?? 'never',
    };
  });
}

/** `interfaces`: the snapshots of the `interfaces` rule (`src/check/interfaces.ts`). */
function parseInterfaces(value: unknown): readonly InterfaceSnapshot[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw configError('interfaces', 'a list');
  return value.map((entry: unknown, index) => {
    const kind = isRecord(entry) ? interfaceKind(entry.kind) : undefined;
    if (!isRecord(entry) || !isRepoPath(entry.snapshot) || kind === undefined)
      throw configError(
        `interfaces[${index}]`,
        `an object with a \`snapshot\` (a repo-relative file) and a \`kind\` (${INTERFACE_KINDS.join(', ')})`,
      );
    const { version } = entry;
    if (version === undefined) return { snapshot: entry.snapshot, kind };
    if (typeof version !== 'string' || version.trim() === '')
      throw configError(`interfaces[${index}].version`, 'a version string');
    return { snapshot: entry.snapshot, kind, version };
  });
}

function interfaceKind(value: unknown): InterfaceKind | undefined {
  return INTERFACE_KINDS.find((kind) => kind === value);
}

/** A repo-relative path: not empty, not absolute, no `..` or `.` segment. */
function isRepoPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    !value.startsWith('/') &&
    !value.includes('\\') &&
    value
      .split('/')
      .every((segment) => segment !== '' && segment !== '..' && segment !== '.')
  );
}

/** The fixture globs a public product gets when it names none. */
export const DEFAULT_PUBLIC_FIXTURES: readonly string[] = [
  '**/fixtures/**',
  '**/testdata/**',
  '**/__fixtures__/**',
  '**/__snapshots__/**',
  '**/__mocks__/**',
  '**/cassettes/**',
  '**/recordings/**',
  '**/__recordings__/**',
  '**/*.har',
];

/**
 * `publicFixtures`: globs of the files held to the documentation hosts and
 * addresses (`src/check/public-fixtures.ts`). The defaults apply on a
 * `public` data boundary; `[]` turns the scan off. A repo with no product
 * section (the harness itself) opts in by listing globs; on another data
 * boundary the key is an error, since such a repo publishes no fixtures.
 */
function parsePublicFixtures(
  value: unknown,
  product: unknown,
): readonly string[] {
  const declared = isRecord(product) ? product.dataBoundary : undefined;
  const boundary = typeof declared === 'string' ? declared : undefined;
  if (value === undefined)
    return boundary === 'public' ? DEFAULT_PUBLIC_FIXTURES : [];
  if (!isStringList(value) || value.some((glob) => glob.trim() === ''))
    throw configError('publicFixtures', 'a list of globs');
  if (boundary !== undefined && boundary !== 'public')
    throw configError(
      'publicFixtures',
      `left out on the ${boundary} data boundary (it is for public repos only)`,
    );
  return value;
}

function parseBodyRules(value: unknown): BodyRules {
  if (value === undefined) return DEFAULT_BODY_RULES;
  if (!isRecord(value)) throw configError('prBody', 'an object');
  const headings = value.headings ?? DEFAULT_BODY_RULES.headings;
  const handoff = value.handoff ?? DEFAULT_BODY_RULES.handoff;
  if (!isStringList(headings))
    throw configError('prBody.headings', 'a list of heading texts');
  if (typeof handoff !== 'boolean')
    throw configError('prBody.handoff', 'true or false');
  return { headings, handoff };
}

function parseProjects(value: unknown): readonly ProjectConfig[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw configError('projects', 'a list');
  return value.map((entry: unknown, index) => {
    const where = `projects[${index}]`;
    if (
      !isRecord(entry) ||
      typeof entry.name !== 'string' ||
      typeof entry.path !== 'string'
    )
      throw configError(where, 'an object with a name and a path');
    return {
      name: entry.name,
      path: entry.path.replace(/\/+$/, '') || '.',
      stages: parseStages(entry.stages ?? {}, `${where}.stages`),
      ...(typeof entry.shape === 'string' ? { shape: entry.shape } : {}),
      ...(entry.artifacts === undefined
        ? {}
        : { artifacts: parseArtifacts(entry.artifacts, `${where}.artifacts`) }),
    };
  });
}

/** A project's built artifacts and their budgets (`check`'s `artifact` part). */
function parseArtifacts(value: unknown, where: string): ArtifactConfig[] {
  if (!Array.isArray(value)) throw configError(where, 'a list');
  return value.map((entry: unknown, index) => {
    const at = `${where}[${index}]`;
    if (
      !isRecord(entry) ||
      typeof entry.path !== 'string' ||
      entry.path === '' ||
      typeof entry.maxBytes !== 'number' ||
      !Number.isSafeInteger(entry.maxBytes) ||
      entry.maxBytes < 1 ||
      (entry.interfaceSnapshot !== undefined &&
        typeof entry.interfaceSnapshot !== 'string')
    )
      throw configError(
        at,
        'an object with a path, maxBytes (a positive whole number) and an optional interfaceSnapshot',
      );
    return {
      path: entry.path,
      maxBytes: entry.maxBytes,
      ...(typeof entry.interfaceSnapshot === 'string'
        ? { interfaceSnapshot: entry.interfaceSnapshot }
        : {}),
    };
  });
}

function parseStages(
  value: unknown,
  where: string,
): Readonly<Record<string, readonly string[]>> {
  if (!isRecord(value)) throw configError(where, 'an object of commands');
  const stages: Record<string, readonly string[]> = {};
  for (const [name, command] of Object.entries(value)) {
    if (!isStringList(command) || command.length === 0)
      throw configError(`${where}.${name}`, 'a command (a list of strings)');
    stages[name] = command;
  }
  return stages;
}

function parseAgent(value: unknown): AgentIdentity | undefined {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    typeof value.name !== 'string' ||
    typeof value.email !== 'string'
  )
    throw configError('agent', 'an object with a name and an email');
  return { name: value.name, email: value.email };
}

function parseSweep(value: unknown): readonly string[] {
  if (value === undefined) return [];
  const disposable = isRecord(value) ? (value.disposable ?? []) : undefined;
  if (!isStringList(disposable))
    throw configError('sweep.disposable', 'a list of directory names');
  return disposable;
}

function parseTrusted(value: unknown): readonly number[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    !value.every((id) => Number.isSafeInteger(id) && Number(id) > 0)
  )
    throw configError(
      'trustedAccounts',
      'a list of GitHub user IDs (positive whole numbers)',
    );
  return value.map(Number);
}

function isStringList(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === 'string')
  );
}

function configError(key: string, expected: string): Error {
  return new Error(`${CONFIG_FILE}: ${key} must be ${expected}`);
}

export interface HarnessConfig {
  readonly prBody: BodyRules;
  /** Undefined: the projects come from the workspaces of `package.json`. */
  readonly projects: readonly ProjectConfig[] | undefined;
  /** The identity restack merges run as; undefined: git's own. */
  readonly agent: AgentIdentity | undefined;
  /** Ignored directory names beyond the defaults that `sweep` may delete. */
  readonly sweepDisposable: readonly string[];
  /**
   * GitHub user IDs (`gh api users/<login> --jq .id`), never logins, trusted
   * like the repo owner by `stack merge` (author and pusher); keep in sync
   * with the TRUSTED list of `trust-gate.yml`.
   */
  readonly trustedAccounts: readonly number[];
  /**
   * The private-content rule lets RFC 1918, link-local and CGNAT addresses
   * pass (`private.allowInternalRanges`; default on for `dataBoundary: 'internal'`).
   */
  readonly allowInternalRanges: boolean;
  /**
   * Globs of the files whose hosts and addresses must be the reserved
   * documentation ones (`publicFixtures`); empty unless the data boundary is
   * `public` or the repo declares none and lists them.
   */
  readonly publicFixtures: readonly string[];
  readonly check: CheckConfig;
  /** Files kept as copies of others, and where they may differ (`src/check/copies.ts`). */
  readonly copies: readonly CopyPair[];
  /** The most lines a file may hold, per language whose linter has no cap (`src/check/file-size.ts`). */
  readonly fileSize: FileSizeLimits;
  /** Generated trees: header, hand-edit and regeneration checks (`src/check/generated.ts`). */
  readonly generated: readonly GeneratedTree[];
  /** Interface snapshots that may only grow within a version (`src/check/interfaces.ts`). */
  readonly interfaces: readonly InterfaceSnapshot[];
  readonly rust: RustConfig;
  /** The curated list direct dependencies must keep to (`src/check/curated-deps.ts`); undefined: no list. */
  readonly curated?: CuratedConfig | undefined;
}

/** The `rust` section. */
interface RustConfig {
  /** Each crate's allowed dependencies (`src/check/crate-layers.ts`); undefined: the rule runs nothing. */
  readonly layers: CrateLayers | undefined;
}

/** The `check` section (`src/check.ts`). */
export interface CheckConfig {
  /** CI test jobs, each running `check --only tests --shard <i>/<n>` (`check --ci-plan`). */
  readonly testShards: number;
  /** Test files run side by side (`bun test --parallel`); off for a suite whose files share state. */
  readonly parallelTests: boolean;
  /**
   * Test groups `check --skip-unaffected` may skip: the files matching
   * `tests` run only when a changed file matches `paths` or `tests`, a module
   * they import changed, or a root config file changed. List every file such
   * a test reads by path (a script, a YAML file, a doc): imports count on
   * their own.
   */
  readonly testInputs: readonly TestInputs[];
  /**
   * How style, pedantic and restriction lints count in every language
   * (docs/guides/quality-contract.md): `error` fails `check`, `warn` reports
   * them and passes. Default `error`; the shapes customers get write `warn`.
   * Formatting, compile errors, the linters' deny-by-default lints, tests and
   * the supply-chain gates fail in both, and an agent's run is always
   * `error`.
   */
  readonly lint: LintLevel;
}

export type LintLevel = 'error' | 'warn';

export interface TestInputs {
  /** Globs of test files, repo-relative. */
  readonly tests: readonly string[];
  /** Globs of the files they read by path, repo-relative. */
  readonly paths: readonly string[];
}

export interface ProjectConfig {
  readonly name: string;
  /** Repo-relative directory, `.` for the root. */
  readonly path: string;
  /** Extra stages run in the project directory when the project changed. */
  readonly stages: Readonly<Record<string, readonly string[]>>;
  /** The shape it was made from (`src/shape.ts`), when it names one. */
  readonly shape?: string;
  /** Built artifacts `check` validates and keeps within budget (a toolchain's `artifact` gate). */
  readonly artifacts?: readonly ArtifactConfig[];
}

export interface ArtifactConfig {
  /** Project-relative path of the built file. */
  readonly path: string;
  /** Largest allowed size in bytes. */
  readonly maxBytes: number;
  /** Project-relative file the artifact's printed interface must equal. */
  readonly interfaceSnapshot?: string;
}

export interface AgentIdentity {
  readonly name: string;
  readonly email: string;
}
