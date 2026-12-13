/**
 * `loopfactory architecture` (docs/plan/build/step-13-quality-tools.md): the
 * architecture map of a change, for the PR body and the review. A table of
 * the changed units, each owned by a system part (`src/architecture/parts.ts`:
 * the `architecture.parts` of `harness.config.ts` plus the workspace
 * packages), with their blast radius and the tests that import them (from
 * the import graph read from source), the parts they import (new ones
 * marked in `--json`), the parts a docs change mentions, the files often
 * changed together with the changed ones (from git history), and with
 * `--mcp` hotspots from a local codebase-memory index (which `--mcp`
 * refreshes, a full index run; without it nothing outside git is touched).
 *
 *   loopfactory architecture [--base <ref>] [--worktree] [--mcp] [--json]
 *
 * Read-only: it prints the markdown section, or the change model as JSON,
 * compared against `--base` (default `origin/main`). A missing insight is a
 * warning in the output, never a failure.
 *
 * Exit codes: 0 printed; 1 the change could not be read; 2 usage error.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { memoryBinary, memoryIndex } from './architecture/memory.ts';
import {
  buildChangeModel,
  couplingCandidates,
  renderSection,
} from './architecture/model.ts';
import type {
  ChangeModel,
  Coupling,
  Insights,
  ModelInput,
  UnitChange,
  UnitInsight,
} from './architecture/model.ts';
import {
  isCodeFile,
  isTestPath,
  layoutOf,
  ownerOf,
  parseParts,
  systemGraph,
} from './architecture/parts.ts';
import type { Layout, Workspace } from './architecture/parts.ts';
import { blastRadius } from './blast-radius.ts';
import type { Io } from './check.ts';
import { isRecord } from './check/shared.ts';
import { configSection } from './harness-config.ts';
import { buildImportGraph } from './import-graph.ts';
import type { ImportGraph } from './import-graph.ts';
import {
  changedFiles,
  compare,
  diffImportLines,
  gitIn,
  recentCommitFiles,
  repoTop,
  resolveBase,
} from './quality/git.ts';
import type { Env, FileChange, Git } from './quality/git.ts';

const USAGE =
  'usage: loopfactory architecture [--base <ref>] [--worktree] [--mcp] [--json]';
const HISTORY_COMMITS = 300;
const MAX_WARNING = 200;

export async function architecture(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
): Promise<number> {
  const options = parseArchitectureArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  try {
    const git = gitIn(await repoTop(gitIn(cwd, env)), env);
    io.log(await mapOf(git, options, env));
    return 0;
  } catch (error) {
    io.error(`architecture: ${errorText(error)}`);
    return 1;
  }
}

export function parseArchitectureArgs(
  args: readonly string[],
): ArchitectureOptions | undefined {
  let options: ArchitectureOptions = {
    base: 'origin/main',
    worktree: false,
    mcp: false,
    json: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--worktree') options = { ...options, worktree: true };
    else if (arg === '--mcp') options = { ...options, mcp: true };
    else if (arg === '--json') options = { ...options, json: true };
    else if (arg === '--base') {
      const base = args[index + 1];
      if (base === undefined || base.startsWith('-')) return undefined;
      options = { ...options, base };
      index += 1;
    } else return undefined;
  }
  return options;
}

async function mapOf(
  git: Git,
  options: ArchitectureOptions,
  env: Env,
): Promise<string> {
  const root = git.cwd;
  const parts = parseParts(await configSection(root, 'architecture'));
  const base = await resolveBase(git, options.base);
  const [changes, importLines, workspaces, previous] = await Promise.all([
    changedFiles(git, base, options.worktree),
    diffImportLines(git, base, options.worktree),
    workspacesAt(git, undefined),
    workspacesAt(git, base),
  ]);
  const layout = layoutOf(parts, workspaces);
  const insights: Insights = { units: new Map(), coupling: [], warnings: [] };
  const warn = (text: string): void => {
    insights.warnings.push(publicWarning(text, root));
  };
  let graph: ImportGraph | undefined;
  try {
    graph = await buildImportGraph(root);
  } catch (error) {
    warn(`import graph unavailable: ${errorText(error)}`);
  }
  const input: ModelInput = {
    layout,
    system: systemGraph(layout),
    baseSystem: systemGraph(layoutOf(parts, previous)),
    changes,
    imports: importsOf(changes, layout, graph),
    importLines,
    docContents: await docContents(git, options.worktree, changes, layout),
  };
  const model = buildChangeModel(input);
  unitInsights(model, insights, graph);
  if (options.mcp) await hotspots(model, insights, root, env, warn);
  insights.coupling.push(...(await coupling(git, changes, layout)));
  if (!options.json) return renderSection(model, insights, options.base);
  const all = buildChangeModel({ ...input, maxUnitsPerOwner: Infinity });
  return JSON.stringify(
    changeJson(model, all.units, insights, options.base),
    undefined,
    2,
  );
}

/** The workspace packages of the working tree, or of a commit. */
async function workspacesAt(
  git: Git,
  commit: string | undefined,
): Promise<Workspace[]> {
  const read = async (path: string): Promise<string | undefined> =>
    commit === undefined
      ? Bun.file(join(git.cwd, path))
          .text()
          .catch(() => undefined)
      : git.run(['show', `${commit}:${path}`]).catch(() => undefined);
  const rootJson = await read('package.json');
  const root = parseJson(rootJson);
  const declared = isRecord(root) ? root.workspaces : undefined;
  const patterns = Array.isArray(declared)
    ? declared
    : isRecord(declared)
      ? declared.packages
      : undefined;
  if (!Array.isArray(patterns)) return [];
  const files = (
    await git.run(
      commit === undefined
        ? ['ls-files', '-z', '--cached', '--others', '--exclude-standard']
        : ['ls-tree', '-r', '-z', '--name-only', commit],
    )
  )
    .split('\0')
    .filter((path) => path.endsWith('/package.json'));
  const globs = patterns
    .filter((pattern): pattern is string => typeof pattern === 'string')
    .map(
      (pattern) => new Bun.Glob(`${pattern.replace(/\/+$/, '')}/package.json`),
    );
  const workspaces: Workspace[] = [];
  for (const file of files.toSorted(compare)) {
    if (file.split('/').includes('node_modules')) continue;
    if (!globs.some((glob) => glob.match(file))) continue;
    const manifest = parseJson(await read(file));
    if (!isRecord(manifest) || typeof manifest.name !== 'string') continue;
    const deps = [
      'dependencies',
      'devDependencies',
      'peerDependencies',
    ].flatMap((field) => {
      const value = manifest[field];
      return isRecord(value) ? Object.keys(value) : [];
    });
    workspaces.push({
      dir: file.slice(0, -'/package.json'.length),
      name: manifest.name,
      deps: [...new Set(deps)].toSorted(compare),
    });
  }
  return workspaces;
}

function importsOf(
  changes: readonly FileChange[],
  layout: Layout,
  graph: ImportGraph | undefined,
): Map<string, string[]> {
  const imports = new Map<string, string[]>();
  if (graph === undefined) return imports;
  const wanted = new Set(
    changes
      .filter(
        (change) =>
          change.status !== 'deleted' &&
          isCodeFile(change.path) &&
          ownerOf(change.path, layout) !== undefined,
      )
      .map((change) => change.path),
  );
  if (wanted.size === 0) return imports;
  // The graph knows importers; the imports of a file are its inverse.
  for (const target of graph.files)
    for (const importer of graph.importersOf([target]))
      if (wanted.has(importer))
        imports.set(importer, [...(imports.get(importer) ?? []), target]);
  return imports;
}

/** The current text of the changed docs files. */
async function docContents(
  git: Git,
  worktree: boolean,
  changes: readonly FileChange[],
  layout: Layout,
): Promise<Map<string, string>> {
  const contents = new Map<string, string>();
  for (const { path, status } of changes) {
    if (status === 'deleted' || ownerOf(path, layout) !== 'docs') continue;
    const text = worktree
      ? await Bun.file(join(git.cwd, path))
          .text()
          .catch(() => undefined)
      : await git.run(['show', `HEAD:${path}`]).catch(() => undefined);
    if (text !== undefined && !text.includes('\0')) contents.set(path, text);
  }
  return contents;
}

/** Tests and blast radius per unit, from the import graph. */
function unitInsights(
  model: ChangeModel,
  insights: Insights,
  graph: ImportGraph | undefined,
): void {
  for (const { unit, files } of model.units) {
    const live = files.filter((file) => file.status !== 'deleted');
    const code = live
      .filter((file) => isCodeFile(file.path))
      .map((file) => file.path);
    const tests = new Set(
      live.filter((file) => isTestPath(file.path)).map((file) => file.path),
    );
    const insight: UnitInsight = { tests: [], hotspots: [] };
    if (graph !== undefined && code.length > 0) {
      for (const importer of graph.importersOf(code))
        if (isTestPath(importer)) tests.add(importer);
      insight.blast = blastRadius(code, graph.importersOf);
    }
    insight.tests = [...tests].toSorted(compare);
    insights.units.set(unit.id, insight);
  }
}

async function hotspots(
  model: ChangeModel,
  insights: Insights,
  root: string,
  env: Env,
  warn: (text: string) => void,
): Promise<void> {
  const binary = memoryBinary(env);
  if (binary === undefined) {
    warn('codebase-memory not found: no hotspots');
    return;
  }
  try {
    const read = await memoryIndex(binary, root, env);
    for (const { unit, files } of model.units) {
      const insight = insights.units.get(unit.id);
      if (insight === undefined) continue;
      insight.hotspots = await read(
        files
          .filter((file) => file.status !== 'deleted' && isCodeFile(file.path))
          .map((file) => file.path),
      );
    }
  } catch (error) {
    warn(`codebase-memory unavailable: ${errorText(error)}`);
  }
}

/** Files often changed with the changed ones, that still exist and are not in this change. */
async function coupling(
  git: Git,
  changes: readonly FileChange[],
  layout: Layout,
): Promise<Coupling[]> {
  const changed = changes.map((change) => change.path);
  const candidates = couplingCandidates(
    await recentCommitFiles(git, HISTORY_COMMITS),
    changed.filter((path) => ownerOf(path, layout) !== undefined),
  );
  const kept: Coupling[] = [];
  for (const candidate of candidates)
    if (
      !changed.includes(candidate.partner) &&
      (await Bun.file(join(git.cwd, candidate.partner)).exists())
    )
      kept.push(candidate);
  return kept;
}

/** `all` lists every changed unit; those not shown in `model` are `hidden`. */
function changeJson(
  model: ChangeModel,
  all: readonly UnitChange[],
  insights: Insights,
  base: string,
): unknown {
  const shown = new Set(model.units.map((change) => change.unit.id));
  return {
    base,
    units: all.map((change) => {
      const { unit, status, files, added, removed } = change;
      const insight = insights.units.get(unit.id);
      const docs = unit.owner === 'docs';
      return {
        id: unit.id,
        hidden: !shown.has(unit.id),
        owner: unit.owner,
        label: unit.label,
        status,
        files: files.map((file) => file.path),
        added,
        removed,
        imports: docs ? [] : change.imports,
        newImports: docs ? [] : change.newImports,
        mentions: docs ? change.imports : [],
        blast: insight?.blast,
        tests:
          insight?.tests ??
          files
            .filter(
              (file) => file.status !== 'deleted' && isTestPath(file.path),
            )
            .map((file) => file.path),
        hotspots: insight?.hotspots ?? [],
      };
    }),
    newSystemEdges: model.newSystemEdges,
    touched: model.touched,
    nonCode: model.nonCode,
    coupling: insights.coupling,
    warnings: insights.warnings,
  };
}

function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** A warning may be pasted into a review: no local paths, one line, bounded. */
function publicWarning(text: string, root: string): string {
  const clean = text
    .replaceAll(root, '.')
    .replaceAll(homedir(), '~')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > MAX_WARNING
    ? `${clean.slice(0, MAX_WARNING - 1)}…`
    : clean;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface ArchitectureOptions {
  readonly base: string;
  readonly worktree: boolean;
  readonly mcp: boolean;
  readonly json: boolean;
}
