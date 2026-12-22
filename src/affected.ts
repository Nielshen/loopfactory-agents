/**
 * `loopfactory check --changed [--base <ref>]` (docs/plan/planning.md,
 * section 8): the tool half of `check` for the files a branch changed
 * (committed since the merge base, staged, unstaged and untracked), so a PR
 * runs only the stages and tests its diff can affect. The rules still run in
 * full.
 *
 * Changed files map to projects: `projects` in `harness.config.ts`, else the
 * workspaces of `package.json`, else the repo as one project. Then:
 *
 * - lint and format run on the changed files that exist;
 * - types run once per changed project that has its own `tsconfig.json`,
 *   and for the root when a changed or deleted file lies outside such a
 *   project;
 * - tests are the test files that import a changed module at any depth
 *   (`src/import-graph.ts`) plus the changed test files. A file that imports
 *   by a computed name (`import(name)`) counts as importing every module of
 *   its project. A deleted module (its importers are no longer in the graph)
 *   and a changed file that is no module and no doc (a fixture, a JSON file,
 *   a skill text) may affect any test of its project, so they select all of
 *   that project's tests. A doc is Markdown under `docs/` or at the top;
 *   the docs rule checks it;
 * - a project's extra `stages` run in its directory when it changed.
 *
 * A changed root config file (`package.json`, the lockfile, `tsconfig*.json`,
 * `bunfig.toml`, a `*.config.ts`) can change any result, so it runs every
 * test and every project's stages. Type errors cross files, and a type-aware
 * lint finding in an unchanged file that imports a changed one shows only in
 * the full `check`, which stays the gate before a merge. Over-selecting is
 * the rule; what still escapes: a file a test reads by a computed path, or a
 * script a test spawns by path, outside the test's own project.
 */
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  baseCommit,
  exec,
  isRecord,
  toolBin,
  tsgolintPath,
} from './check/shared.ts';
import type { ProjectConfig } from './harness-config.ts';
import { MODULE_FILE, buildImportGraph } from './import-graph.ts';
import { nestedWebDirs } from './shape.ts';
import { toolchainsAt } from './toolchains/index.ts';
import type { Toolchain } from './toolchains/toolchain.ts';

export const TEST_FILE = /(?:^|[./_])(?:test|spec)\.[cm]?[jt]sx?$/;
export const ROOT_CONFIG =
  /^(?:package\.json|bun\.lockb?|tsconfig[\w.-]*\.json|bunfig\.toml|[\w.-]+\.config\.[cm]?[jt]s)$/;
const LINTABLE = MODULE_FILE;

/** The tools of `check --changed`, side by side; one result each. */
export async function runChangedTools(
  root: string,
  request: ChangedRequest,
): Promise<ChangedToolResult[]> {
  const base =
    request.base === undefined
      ? await baseCommit(root, request.env)
      : await mergeBase(root, request.base, request.env);
  if (base === undefined)
    return [
      {
        name: 'changed',
        code: 1,
        output: `no base to compare with${request.base === undefined ? '' : `: ${request.base} does not resolve`}`,
      },
    ];
  let change: Change;
  try {
    change = await changedFiles(root, base, request.env);
  } catch (error) {
    return [
      {
        name: 'changed',
        code: 1,
        output: error instanceof Error ? error.message : String(error),
      },
    ];
  }
  const projects = request.projects ?? (await workspaceProjects(root));
  const graph = await buildImportGraph(root);
  const plan = planChanged(change, projects, graph);
  const include = request.include ?? (() => true);
  return Promise.all(
    commands(plan, root, request)
      .filter((tool) => include(tool.name))
      .map(async (tool) => {
        if (tool.command === undefined)
          return { name: tool.name, code: 0, output: '', skipped: tool.skip };
        const result = await exec(tool.command, {
          cwd: tool.cwd,
          env: tool.env,
        });
        return {
          name: tool.name,
          code: result.code,
          output: `${result.stdout}${result.stderr}`,
        };
      }),
  );
}

/**
 * What a change runs: pure, from the projects and the import graph. Lint and
 * format see the files that exist; types and tests also count the deleted
 * ones.
 */
export function planChanged(
  change: Change,
  projects: readonly ProjectConfig[],
  graph: GraphView,
): ChangedPlan {
  const all = withRoot(projects);
  const changed = [...change.files, ...change.deleted, ...(change.other ?? [])];
  const global = changed.some((file) => ROOT_CONFIG.test(file));
  const touched = global
    ? all
    : all.filter((project) =>
        changed.some((file) => projectOf(file, all) === project),
      );
  const wholeProjects = new Set<ProjectConfig | undefined>();
  for (const file of changed)
    if (selectsProject(file, change.deleted.includes(file)))
      wholeProjects.add(projectOf(file, all));
  const modules = change.files.filter((file) => MODULE_FILE.test(file));
  // A file that imports by a computed name may load any module of its
  // project: it counts as a dependent of every changed one there.
  const changedProjects = new Set(
    [
      ...modules,
      ...change.deleted.filter((file) => MODULE_FILE.test(file)),
    ].map((file) => projectOf(file, all)),
  );
  const opaque = graph.opaque.filter((file) =>
    changedProjects.has(projectOf(file, all)),
  );
  const tests = new Set<string>();
  for (const file of graph.dependentsOf([...modules, ...opaque]))
    if (TEST_FILE.test(file)) tests.add(file);
  for (const file of graph.files)
    if (
      TEST_FILE.test(file) &&
      (global || wholeProjects.has(projectOf(file, all)))
    )
      tests.add(file);
  return {
    files: change.files,
    deleted: change.deleted,
    projects: touched,
    tests: [...tests].toSorted(),
  };
}

/** The deepest project whose directory holds `file`; the root otherwise. */
export function projectOf(
  file: string,
  projects: readonly ProjectConfig[],
): ProjectConfig | undefined {
  let owner: ProjectConfig | undefined;
  for (const project of projects) {
    const inside = project.path === '.' || file.startsWith(`${project.path}/`);
    if (
      inside &&
      (owner === undefined || project.path.length > owner.path.length)
    )
      owner = project;
  }
  return owner;
}

/**
 * Whether a changed file may be read by any test of its project: a deleted
 * module (its importers at the base are not in the graph any more), and any
 * file that is no module and no doc (a fixture, a JSON file, a skill text).
 * A doc is Markdown under a `docs/` folder or at the repo's top level.
 */
function selectsProject(file: string, deleted: boolean): boolean {
  if (MODULE_FILE.test(file)) return deleted && !TEST_FILE.test(file);
  if (!file.endsWith('.md')) return true;
  return !(
    file.startsWith('docs/') ||
    file.includes('/docs/') ||
    !file.includes('/')
  );
}

function commands(
  plan: ChangedPlan,
  root: string,
  request: ChangedRequest,
): Tool[] {
  const bun = process.execPath;
  const env = request.env;
  const lintable = plan.files.filter((file) => LINTABLE.test(file));
  const lintFormat = env.GITHUB_ACTIONS === 'true' ? ['--format=github'] : [];
  const tools: Tool[] = [];
  if (request.lint)
    tools.push({
      name: 'lint',
      command:
        lintable.length === 0
          ? undefined
          : [bun, toolBin('oxlint', 'oxlint'), ...lintFormat, ...lintable],
      cwd: root,
      env: { ...env, OXLINT_TSGOLINT_PATH: tsgolintPath() },
      skip: 'no changed source files',
    });
  tools.push(
    {
      name: 'format',
      command:
        plan.files.length === 0
          ? undefined
          : [
              bun,
              toolBin('oxfmt', 'oxfmt'),
              '--check',
              '--no-error-on-unmatched-pattern',
              ...plan.files,
            ],
      cwd: root,
      env,
      skip: 'no changed files',
    },
    ...typeTools(plan, root, request, bun),
    {
      name: 'tests',
      command:
        plan.tests.length === 0
          ? undefined
          : [
              bun,
              'test',
              ...(request.parallelTests === true ? ['--parallel'] : []),
              ...(request.shard === undefined
                ? []
                : [`--shard=${request.shard}`]),
              ...plan.tests.map((file) => `./${file}`),
            ],
      cwd: root,
      env: { ...env, TZ: 'UTC', CI: 'true' },
      skip: 'no affected tests',
    },
  );
  for (const project of plan.projects)
    for (const [name, command] of Object.entries(project.stages))
      tools.push({
        name: `${project.name}:${name}`,
        command: [...command],
        cwd: join(root, project.path),
        env,
        skip: '',
      });
  return tools;
}

function typeTools(
  plan: ChangedPlan,
  root: string,
  request: ChangedRequest,
  bun: string,
): Tool[] {
  const tsc = toolBin('typescript', 'tsc');
  const own = plan.projects.filter(
    (project) => project.path !== '.' && request.hasTsconfig(project.path),
  );
  const rootNeeded = [...plan.files, ...plan.deleted].some(
    (file) => !own.some((project) => file.startsWith(`${project.path}/`)),
  );
  return [
    ...(rootNeeded && request.hasTsconfig('.')
      ? [
          {
            name: 'types',
            command: [bun, tsc, '--noEmit'],
            cwd: root,
            env: request.env,
            skip: '',
          },
        ]
      : []),
    ...own.map((project) => ({
      name: `types:${project.name}`,
      command: [bun, tsc, '--noEmit', '-p', project.path],
      cwd: root,
      env: request.env,
      skip: '',
    })),
    // As the full check: a web dir without its tsconfig.json is red in both.
    ...nestedWebDirs(plan.projects).map((dir) => ({
      name: `types:${dir}`,
      command: [bun, tsc, '--noEmit', '-p', dir],
      cwd: root,
      env: request.env,
      skip: '',
    })),
  ];
}

/**
 * Every path the branch changed (existing, deleted and other), against
 * `--base <ref>` or the default base; undefined when git cannot compare,
 * which `runChangedTools` reports.
 */
export async function changedPaths(
  root: string,
  base: string | undefined,
  env: Record<string, string | undefined>,
): Promise<string[] | undefined> {
  const commit =
    base === undefined
      ? await baseCommit(root, env)
      : await mergeBase(root, base, env);
  if (commit === undefined) return undefined;
  try {
    const change = await changedFiles(root, commit, env);
    return [...change.files, ...change.deleted, ...(change.other ?? [])];
  } catch {
    return undefined;
  }
}

/**
 * The projects whose toolchain steps a change runs: those with a changed
 * file under them that matches one of their toolchains' `affects` globs, or
 * all of them when `harness.config.ts` changed (an artifact's budget or
 * snapshot). A project runs whole, as an incremental build makes that cheap.
 */
export function toolchainProjects(
  root: string,
  projects: readonly ProjectConfig[],
  changed: readonly string[],
  toolchainsOf: (
    dir: string,
    shape?: string,
  ) => readonly Toolchain[] = toolchainsAt,
): ProjectConfig[] {
  const config = changed.includes('harness.config.ts');
  return projects.filter((project) => {
    if (config)
      return toolchainsOf(join(root, project.path), project.shape).length > 0;
    const prefix = project.path === '.' ? '' : `${project.path}/`;
    const inside = changed
      .filter((file) => file.startsWith(prefix))
      .map((file) => file.slice(prefix.length));
    return toolchainsOf(join(root, project.path), project.shape).some(
      (toolchain) =>
        toolchain.affects.some((pattern) => {
          const glob = new Bun.Glob(pattern);
          return inside.some((file) => glob.match(file));
        }),
    );
  });
}

/**
 * Changed since `base`: committed, staged, unstaged, untracked. `files` are
 * the regular files that exist, `deleted` the paths that are gone, `other` a
 * changed symlink or submodule. Throws when git cannot compare: an empty
 * list must mean that nothing changed.
 */
export async function changedFiles(
  root: string,
  base: string,
  env: Record<string, string | undefined>,
): Promise<Change> {
  const diff = await exec(['git', 'diff', '--name-only', '-z', base], {
    cwd: root,
    env,
  });
  if (diff.code !== 0)
    throw new Error(`git diff against ${base} failed: ${diff.stderr.trim()}`);
  const untracked = await exec(
    ['git', 'ls-files', '-z', '--others', '--exclude-standard'],
    { cwd: root, env },
  );
  if (untracked.code !== 0)
    throw new Error(`git ls-files failed: ${untracked.stderr.trim()}`);
  const names = [
    ...new Set(`${diff.stdout}${untracked.stdout}`.split('\0')),
  ].filter((name) => name !== '');
  const files: string[] = [];
  const deleted: string[] = [];
  const other: string[] = [];
  for (const name of names) {
    const info = await lstat(join(root, name)).catch(() => undefined);
    if (info === undefined) deleted.push(name);
    else if (info.isFile()) files.push(name);
    else other.push(name);
  }
  return {
    files: files.toSorted(),
    deleted: deleted.toSorted(),
    other: other.toSorted(),
  };
}

async function mergeBase(
  root: string,
  ref: string,
  env: Record<string, string | undefined>,
): Promise<string | undefined> {
  const found = await exec(['git', 'merge-base', 'HEAD', ref], {
    cwd: root,
    env,
  });
  return found.code === 0 ? found.stdout.trim() : undefined;
}

/** The workspaces of `package.json` as projects (`packages/*` globs expanded). */
async function workspaceProjects(root: string): Promise<ProjectConfig[]> {
  const text = await readFile(join(root, 'package.json'), 'utf8').catch(
    () => '{}',
  );
  const manifest: unknown = JSON.parse(text);
  const declared = isRecord(manifest) ? manifest.workspaces : undefined;
  const patterns = Array.isArray(declared)
    ? declared
    : isRecord(declared)
      ? declared.packages
      : undefined;
  if (!Array.isArray(patterns)) return [];
  const projects: ProjectConfig[] = [];
  for (const pattern of patterns) {
    if (typeof pattern !== 'string') continue;
    const glob = new Bun.Glob(`${pattern.replace(/\/+$/, '')}/package.json`);
    for await (const path of glob.scan({ cwd: root, onlyFiles: true })) {
      if (path.split('/').includes('node_modules')) continue;
      const dir = path.slice(0, -'/package.json'.length);
      projects.push({ name: dir, path: dir, stages: {} });
    }
  }
  return projects;
}

function withRoot(projects: readonly ProjectConfig[]): ProjectConfig[] {
  return projects.some((project) => project.path === '.')
    ? [...projects]
    : [{ name: 'root', path: '.', stages: {} }, ...projects];
}

export interface ChangedRequest {
  /** `--base <ref>`; undefined: the merge base with `main` (CI: the PR base). */
  readonly base: string | undefined;
  readonly env: Record<string, string | undefined>;
  /** Undefined: the workspaces of `package.json`. */
  readonly projects: readonly ProjectConfig[] | undefined;
  /** False when a lint baseline compares the findings instead. */
  readonly lint: boolean;
  readonly hasTsconfig: (dir: string) => boolean;
  /** `bun test --parallel` (`check.parallelTests`); undefined: one file at a time. */
  readonly parallelTests?: boolean;
  /** `--shard <i>/<n>`: one slice of the affected test files. */
  readonly shard?: string;
  /** `--only`: the tools to run; undefined: all of them. */
  readonly include?: (tool: string) => boolean;
}

export interface ChangedPlan {
  /** Changed files that exist: lint and format see these. */
  readonly files: readonly string[];
  /** Deleted (or renamed-away) paths. */
  readonly deleted: readonly string[];
  /** The projects whose stages run. */
  readonly projects: readonly ProjectConfig[];
  /** Repo-relative test files to run. */
  readonly tests: readonly string[];
}

/** What a branch changed against its base. */
export interface Change {
  readonly files: readonly string[];
  readonly deleted: readonly string[];
  /** A changed symlink or submodule: no file lint or format can read, but a change. */
  readonly other?: readonly string[];
}

/** What `planChanged` needs of the import graph. */
export interface GraphView {
  readonly files: readonly string[];
  /** Files with an import by a computed name. */
  readonly opaque: readonly string[];
  readonly dependentsOf: (targets: readonly string[]) => string[];
}

export interface ChangedToolResult {
  readonly name: string;
  readonly code: number;
  readonly output: string;
  readonly skipped?: string;
}

interface Tool {
  readonly name: string;
  readonly command: string[] | undefined;
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
  readonly skip: string;
}
