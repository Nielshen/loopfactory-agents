/**
 * Shapes as compositions (docs/plan/inheritance.md, section 5), imported by a
 * product's `harness.config.ts` as `@nielshen/loopfactory/shape`:
 *
 *   export default defineConfig({
 *     product: { summary, domain, dataBoundary, owner },
 *     projects: [project('client', shape('bun-web'))],
 *   });
 *
 * A shape is the repo base (`shapes/base/`) plus one composition of project
 * pieces (`shapes/<name>/project/`, placed at the project's path) and, in a
 * repo of its own, repo pieces (`shapes/<name>/repo/`). `defineConfig` checks
 * the product block and the projects and fills in what the shape implies,
 * such as the acceptance entry of a web project, so the file holds only
 * what differs. The result is the plain object every reader of the file
 * takes (src/harness-config.ts).
 */
import { join } from 'node:path';
import { isRecord } from './check/shared.ts';
import type { ArtifactConfig, LintLevel } from './harness-config.ts';
import type { ToolchainId } from './toolchains/toolchain.ts';

const NAME = /^[a-z][a-z0-9-]*$/;
/** `.` or a relative path of lowercase segments, never `..`. */
const PROJECT_PATH = /^(?:\.|(?!\.)[a-z0-9._-]+(?:\/(?!\.)[a-z0-9._-]+)*)$/;
/** Line and paragraph separators beside the ASCII control characters. */
const SEPARATORS = new Set([0x20_28, 0x20_29]);
const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]*(?:\/[A-Za-z0-9._-]+)?$/;

/**
 * The shapes: toolchains, CI input, TypeScript base, acceptance adapter and
 * the files a tool loads from outside (knip's entry points), per project. A
 * shape's toolchains are language modules in `src/toolchains/` (ADR 0013);
 * its config files are the shape's project pieces, and `lint` is the
 * `check.lint` a new repo of it starts with. A wasm app is one project with
 * two toolchains: Cargo at its root and a Bun project in `web/`, built
 * first, as the component embeds `web/dist`
 * (docs/guides/wasm-app-architecture.md, "Two toolchains in one project").
 */
const SHAPES = {
  'bun-web': {
    toolchains: ['bun'],
    lint: 'error',
    tsconfigLib: ['esnext', 'dom'],
    ci: { bunVersionFile: 'package.json' },
    entries: ['src/server.ts', 'src/main.ts'],
    acceptance: (path: string) => ({
      adapter: 'web',
      url: 'http://127.0.0.1:{port}/',
      start: ['bun', join(path, 'src/server.ts')],
      ready: '#app[data-ready]',
    }),
  },
  'rust-wasm': {
    toolchains: ['cargo', 'bun'],
    lint: 'warn',
    ci: { rustToolchainFile: 'rust-toolchain.toml' },
    entries: ['web/src/app/main.ts', 'web/src/**/*.test.ts', 'web/*.config.ts'],
    web: 'web',
  },
  'rust-native': {
    toolchains: ['rust-native'],
    lint: 'warn',
    ci: { rustToolchainFile: 'rust-toolchain.toml' },
    entries: [],
  },
} satisfies Record<string, ShapeDefinition>;

/** The repo-level files a tool loads from outside, beside the projects' own. */
const REPO_ENTRIES = ['*.config.ts', 'acceptance/*.spec.ts'];

/** The whole config of a product repo, checked, with the shape's defaults filled in. */
export function defineConfig<Config extends ConfigInput>(
  config: Config,
): Config & DefinedConfig {
  const product = parseProduct(config.product);
  if (product === undefined)
    throw new Error(
      'harness.config.ts: product must be { summary, domain, dataBoundary, owner, neverHost? }',
    );
  const projects = config.projects ?? [];
  checkProjects(projects);
  return {
    ...config,
    product,
    projects,
    acceptance: withShapeAcceptance(config.acceptance, projects),
  };
}

/** One project of the product: its name, its shape and its directory (default the root). */
export function project(
  name: string,
  shaped: ShapeRef,
  options: ProjectOptions = {},
): ShapedProject {
  if (!NAME.test(name))
    throw new Error(`project name "${name}" must be lowercase, e.g. client`);
  return {
    name,
    shape: shaped.name,
    path: projectPath(options.path ?? '.'),
    stages: { ...options.stages },
    ...(options.artifacts === undefined
      ? {}
      : { artifacts: [...options.artifacts] }),
  };
}

/** A shape by name; throws for an unknown one. */
export function shape(name: string): ShapeRef {
  if (!isShapeName(name))
    throw new Error(
      `unknown shape "${name}"; known: ${Object.keys(SHAPES).join(', ')}`,
    );
  return { name };
}

/** The entry points of knip for a defined config: the repo's and each project's. */
export function entryPoints(config: unknown): string[] {
  const projects = isRecord(config) ? config.projects : undefined;
  const shaped = Array.isArray(projects)
    ? projects.filter(isShapedProject)
    : [];
  return [
    ...REPO_ENTRIES,
    ...shaped.flatMap((entry) =>
      shapeDefinition(entry.shape).entries.map((file) =>
        entry.path === '.' ? file : `${entry.path}/${file}`,
      ),
    ),
  ];
}

/** The nested Bun projects of a defined config, for knip's workspaces. */
export function workspaceDirs(config: unknown): string[] {
  return nestedWebDirs(shapedProjects(config));
}

/**
 * The repo-relative directories of the Bun projects nested in the given
 * projects (a wasm app's `web/`), whose types `check` checks with their own
 * `tsconfig.json`.
 */
export function nestedWebDirs(
  projects: readonly { readonly path: string; readonly shape?: string }[],
): string[] {
  return projects.flatMap(({ path, shape: name }) => {
    const web =
      name !== undefined && isShapeName(name)
        ? shapeDefinition(name).web
        : undefined;
    if (web === undefined) return [];
    return [path === '.' ? web : `${path}/${web}`];
  });
}

/** The product block of a config, checked; undefined when it is missing or malformed. */
export function parseProduct(value: unknown): Product | undefined {
  if (!isRecord(value)) return undefined;
  const { summary, domain, dataBoundary, owner, neverHost } = value;
  if (
    !isText(summary) ||
    !isText(domain) ||
    !isText(dataBoundary) ||
    !isText(owner) ||
    !OWNER.test(owner) ||
    (neverHost !== undefined && typeof neverHost !== 'boolean')
  )
    return undefined;
  return {
    summary,
    domain,
    dataBoundary,
    owner,
    ...(neverHost === undefined ? {} : { neverHost }),
  };
}

/** The projects of a config that name a shape. */
export function shapedProjects(config: unknown): ShapedProject[] {
  const projects = isRecord(config) ? config.projects : undefined;
  return Array.isArray(projects) ? projects.filter(isShapedProject) : [];
}

function checkProjects(projects: readonly ProjectInput[]): void {
  const names = new Set<string>();
  const paths = new Set<string>();
  for (const entry of projects) {
    if (names.has(entry.name) || paths.has(entry.path))
      throw new Error(
        `harness.config.ts: project ${entry.name} at ${entry.path} is listed twice`,
      );
    names.add(entry.name);
    paths.add(entry.path);
  }
}

/** The acceptance section with an entry for every project whose shape has an adapter. */
function withShapeAcceptance(
  acceptance: unknown,
  projects: readonly ProjectInput[],
): Record<string, unknown> {
  const given = isRecord(acceptance) ? acceptance : {};
  const own = isRecord(given.projects) ? given.projects : {};
  const derived = Object.fromEntries(
    projects.filter(isShapedProject).flatMap((entry) => {
      const { acceptance: adapter } = shapeDefinition(entry.shape);
      return adapter === undefined ? [] : [[entry.name, adapter(entry.path)]];
    }),
  );
  return { ...given, projects: { ...derived, ...own } };
}

/** The definition of a known shape. */
export function shapeDefinition(name: ShapeName): ShapeDefinition {
  return SHAPES[name];
}

function isShapedProject(value: unknown): value is ShapedProject {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    typeof value.path === 'string' &&
    typeof value.shape === 'string' &&
    isShapeName(value.shape)
  );
}

export function isShapeName(name: string): name is ShapeName {
  return Object.hasOwn(SHAPES, name);
}

function projectPath(path: string): string {
  if (!PROJECT_PATH.test(path))
    throw new Error(
      `project path "${path}" must be . or a relative path of lowercase segments, e.g. apps/status`,
    );
  return path;
}

/** Non-empty text on one line: it goes into Markdown, TypeScript and CODEOWNERS. */
function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && !hasControl(value);
}

function hasControl(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || SEPARATORS.has(code)) return true;
  }
  return false;
}

export interface ShapeRef {
  readonly name: ShapeName;
}

export interface ShapeDefinition {
  /** The toolchains the shape builds with; a host must already have every one. */
  readonly toolchains: readonly ToolchainId[];
  /**
   * The `check.lint` a new repo of the shape starts with: `warn` for the
   * shapes customers get, `error` for ours; the repo may change it.
   */
  readonly lint: LintLevel;
  /** The TypeScript `lib` of a Bun shape. */
  readonly tsconfigLib?: readonly string[];
  /** The CI inputs, such as the file that pins the toolchain's version. */
  readonly ci: Readonly<Record<string, string>>;
  /** Project-relative files a tool loads from outside. */
  readonly entries: readonly string[];
  /** The acceptance entry of a project at `path`; none for a shape without an adapter yet. */
  readonly acceptance?: (path: string) => Record<string, unknown>;
  /** The project-relative Bun project the shape nests (a wasm app's frontend), built before the rest. */
  readonly web?: string;
}

export interface ProjectOptions {
  /** Repo-relative directory; default `.`. */
  readonly path?: string;
  /** Extra stages run in the project directory when it changed. */
  readonly stages?: Readonly<Record<string, readonly string[]>>;
  /** Built artifacts `check` validates and keeps within budget, e.g. a wasm component. */
  readonly artifacts?: readonly ArtifactConfig[];
}

export interface ShapedProject extends ProjectInput {
  readonly shape: ShapeName;
}

interface ConfigInput {
  readonly product: Product;
  readonly projects?: readonly ProjectInput[];
  readonly acceptance?: unknown;
}

interface DefinedConfig {
  readonly product: Product;
  readonly projects: readonly ProjectInput[];
  readonly acceptance: Record<string, unknown>;
}

/** The product block (docs/plan/placement.md, section 6.2), written once by `new-app` or `setup`. */
export interface Product {
  readonly summary: string;
  readonly domain: string;
  /** Who may see the data the product holds, e.g. `public` or `personal`. */
  readonly dataBoundary: string;
  /** The GitHub login or `org/team` that owns the code (`CODEOWNERS`). */
  readonly owner: string;
  /** A repo that may never host another product's project. */
  readonly neverHost?: boolean;
}

interface ProjectInput {
  readonly name: string;
  readonly shape?: ShapeName;
  readonly path: string;
  readonly stages: Readonly<Record<string, readonly string[]>>;
  readonly artifacts?: readonly ArtifactConfig[];
}

export type ShapeName = keyof typeof SHAPES;
