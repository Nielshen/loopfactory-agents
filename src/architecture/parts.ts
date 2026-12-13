/**
 * The system parts of the architecture map and which part owns a path. The
 * parts come from the `architecture.parts` section of `harness.config.ts`
 * (an id, an optional label and the folders it owns; a folder ending in `/*`
 * makes each child folder a unit of its own) and from the workspace
 * packages: a workspace no configured part covers is a part of its own. Two
 * parts are always there: `repo` (code and CI outside every part) and `docs`
 * (`docs/` and the Markdown files at the root).
 */
import { posix } from 'node:path';
import { isRecord } from '../check/shared.ts';
import { compare } from '../quality/git.ts';

const ID = /^[A-Za-z][A-Za-z0-9_]*$/;
const RESERVED = new Set(['repo', 'docs']);
const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const URL = /\w+:\/\/\S+/g;

/** The configured parts; throws on a malformed section. */
export function parseParts(section: unknown): PartConfig[] {
  if (section === undefined) return [];
  const parts = isRecord(section) ? section.parts : undefined;
  if (!Array.isArray(parts))
    throw new Error(
      'architecture.parts in harness.config.ts must be a list of { id, label?, paths }',
    );
  const ids = new Set<string>();
  return parts.map((part: unknown) => {
    const id = isRecord(part) ? part.id : undefined;
    const label = isRecord(part) ? (part.label ?? id) : undefined;
    const paths = isRecord(part) ? part.paths : undefined;
    if (
      typeof id !== 'string' ||
      !ID.test(id) ||
      RESERVED.has(id) ||
      ids.has(id) ||
      typeof label !== 'string' ||
      !Array.isArray(paths) ||
      paths.length === 0 ||
      !paths.every(
        (path) =>
          typeof path === 'string' &&
          path !== '' &&
          !path.startsWith('/') &&
          !path.split('/').includes('..'),
      )
    )
      throw new Error(
        `architecture part ${JSON.stringify(id)}: a unique id (letters, digits, _; not repo or docs), an optional label and a non-empty list of folders inside the repo`,
      );
    ids.add(id);
    return {
      id,
      label,
      paths: paths.map((path) => String(path).replace(/\/+$/, '')),
    };
  });
}

/** The parts and the folders they own, for the configured parts and the workspaces. */
export function layoutOf(
  configured: readonly PartConfig[],
  workspaces: readonly Workspace[],
): Layout {
  const dirs: DirOwner[] = configured.flatMap((part) =>
    part.paths.map((path) => {
      const dir = path.endsWith('/*') ? path.slice(0, -2) : path;
      return {
        dir,
        owner: part.id,
        perChild: path.endsWith('/*'),
        configured: true,
        workspace: workspaces.some((workspace) => workspace.dir === dir),
      };
    }),
  );
  const covered = (dir: string): boolean =>
    dirs.some((owned) => dir === owned.dir || dir.startsWith(`${owned.dir}/`));
  const nodes: SystemNode[] = configured.map(({ id, label }) => ({
    id,
    label,
  }));
  const ids = new Set([...nodes.map((node) => node.id), ...RESERVED]);
  for (const workspace of workspaces.toSorted((a, b) =>
    compare(a.dir, b.dir),
  )) {
    if (workspace.dir === '' || workspace.dir === '.' || covered(workspace.dir))
      continue;
    const raw = workspace.dir.replace(/[^A-Za-z0-9]/g, '_');
    const id = ids.has(raw) ? `pkg_${raw}` : raw;
    if (ids.has(id)) continue;
    ids.add(id);
    nodes.push({ id, label: workspace.name.replace(/^@[^/]+\//, '') });
    dirs.push({
      dir: workspace.dir,
      owner: id,
      perChild: false,
      configured: false,
      workspace: true,
    });
  }
  nodes.push({ id: 'repo', label: 'repo' }, { id: 'docs', label: 'docs' });
  return {
    nodes,
    dirs: dirs.toSorted(
      (a, b) =>
        b.dir.length - a.dir.length ||
        Number(b.configured) - Number(a.configured),
    ),
    workspaces,
  };
}

/** The system graph: the parts and the dependency edges between workspace packages. */
export function systemGraph(layout: Layout): SystemGraph {
  const edges = new Map<string, Edge>();
  for (const workspace of layout.workspaces) {
    const from = ownerOfWorkspace(workspace, layout);
    if (from === undefined) continue;
    for (const dep of workspace.deps) {
      const target = layout.workspaces.find((other) => other.name === dep);
      const to =
        target === undefined ? undefined : ownerOfWorkspace(target, layout);
      if (to === undefined || to === from) continue;
      edges.set(`${from}->${to}`, { from, to });
    }
  }
  return {
    nodes: layout.nodes.map((node) => ({ ...node })),
    edges: [...edges.values()].toSorted(
      (a, b) => compare(a.from, b.from) || compare(a.to, b.to),
    ),
  };
}

/** The unit a path belongs to; undefined for a file no part owns. */
export function unitOf(path: string, layout: Layout): Unit | undefined {
  const match = ownerMatch(path, layout);
  if (match === undefined) return undefined;
  const label = unitLabel(path, match);
  return {
    id: `${match.owner}__${label.replace(/[^A-Za-z0-9_]/g, '_')}`,
    label,
    owner: match.owner,
  };
}

/** The part an import points at: a workspace package by name, a relative path by its owner. */
export function resolveImport(
  fromFile: string,
  specifier: string,
  layout: Layout,
): string | undefined {
  const workspace = layout.workspaces.find(
    (candidate) =>
      specifier === candidate.name ||
      specifier.startsWith(`${candidate.name}/`),
  );
  if (workspace !== undefined) return ownerOfWorkspace(workspace, layout);
  if (specifier.startsWith('./') || specifier.startsWith('../'))
    return ownerOf(
      posix.normalize(posix.join(posix.dirname(fromFile), specifier)),
      layout,
    );
  return undefined;
}

/** The parts a Markdown text mentions by folder or package name, `docs` left out. */
export function docRefs(content: string, layout: Layout): string[] {
  const text = content.replace(URL, ' ');
  const refs: string[] = [];
  const dirs = [...new Set(layout.dirs.map((owned) => owned.dir))]
    .toSorted((a, b) => b.length - a.length || compare(a, b))
    // A one-segment folder needs its slash, like `app/`, or prose matches it.
    .map((dir) =>
      dir.includes('/') ? `${escape(dir)}(?![\\w-])` : `${escape(dir)}\\/`,
    );
  if (dirs.length > 0)
    for (const [match] of text.matchAll(
      new RegExp(`(?<![\\w-]|[\\w-]\\/)(?:${dirs.join('|')})`, 'g'),
    )) {
      const owner = ownerOf(`${match.replace(/\/$/, '')}/`, layout);
      if (owner !== undefined) refs.push(owner);
    }
  const names = layout.workspaces
    .map((workspace) => workspace.name)
    .toSorted((a, b) => b.length - a.length)
    .map(escape);
  if (names.length > 0)
    for (const [match] of text.matchAll(
      new RegExp(`(?<![\\w@/-])(?:${names.join('|')})(?![\\w-])`, 'g'),
    )) {
      const workspace = layout.workspaces.find(
        (candidate) => candidate.name === match,
      );
      const owner =
        workspace === undefined
          ? undefined
          : ownerOfWorkspace(workspace, layout);
      if (owner !== undefined) refs.push(owner);
    }
  return [...new Set(refs.filter((ref) => ref !== 'docs'))].toSorted(compare);
}

/** The module specifiers an import or export line names. */
export function importSpecifiers(line: string): string[] {
  const found: string[] = [];
  const collect = (pattern: RegExp): void => {
    for (const match of line.matchAll(pattern))
      if (match[2] !== undefined && match[2] !== '') found.push(match[2]);
  };
  if (/^\s*(?:import|export|\})/.test(line))
    collect(/\bfrom\s*(['"])([^'"]+)\1/g);
  collect(/\bimport\s*(['"])([^'"]+)\1/g);
  collect(/\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g);
  return [...new Set(found)];
}

export function isTestPath(path: string): boolean {
  return (
    path.includes('.test.') ||
    path.includes('.spec.') ||
    path.includes('/test/') ||
    path.includes('/tests/') ||
    path.startsWith('test/') ||
    path.startsWith('tests/')
  );
}

function ownerOfWorkspace(
  workspace: Workspace,
  layout: Layout,
): string | undefined {
  return ownerOf(`${workspace.dir}/package.json`, layout);
}

export function ownerOf(path: string, layout: Layout): string | undefined {
  return ownerMatch(path, layout)?.owner;
}

/** The longest owning folder wins, a configured one on a tie; then docs, then repo. */
function ownerMatch(path: string, layout: Layout): OwnerMatch | undefined {
  const owned = layout.dirs.find((candidate) =>
    path.startsWith(`${candidate.dir}/`),
  );
  if (owned !== undefined) return { kind: 'part', ...owned };
  if (path.startsWith('docs/') || (!path.includes('/') && path.endsWith('.md')))
    return { kind: 'docs', owner: 'docs' };
  if (isCodeFile(path) || path.startsWith('.github/'))
    return { kind: 'repo', owner: 'repo' };
  return undefined;
}

export function isCodeFile(path: string): boolean {
  return CODE_FILE.test(path);
}

function unitLabel(path: string, match: OwnerMatch): string {
  if (match.kind === 'docs') {
    const parts = path.split('/');
    if (parts[0] !== 'docs') return stem(path).toLowerCase();
    return parts.length > 2 ? (parts[1] ?? 'docs') : 'docs';
  }
  if (match.kind === 'repo') {
    if (path.startsWith('.github/')) return 'ci';
    return path.includes('/') ? (path.split('/')[0] ?? '') : 'root-config';
  }
  const parts = path.slice(match.dir.length + 1).split('/');
  if (match.perChild) return parts[0] ?? '';
  if (parts[0] === 'test' || parts[0] === 'tests') return 'tests';
  if (parts[0] === 'src') {
    if (parts.length > 2) return `${parts[1] ?? ''}/`;
    return stem(parts[1] ?? '');
  }
  if (match.workspace) return 'config';
  return parts.length > 1 ? `${parts[0] ?? ''}/` : stem(parts[0] ?? '');
}

function stem(file: string): string {
  return posix.basename(file).replace(/\.[^.]+$/, '');
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

type OwnerMatch =
  | ({ readonly kind: 'part' } & DirOwner)
  | { readonly kind: 'docs'; readonly owner: string }
  | { readonly kind: 'repo'; readonly owner: string };

export interface PartConfig {
  readonly id: string;
  readonly label: string;
  /** Folders relative to the root; `x/*` makes each child of `x` a unit. */
  readonly paths: readonly string[];
}

export interface Layout {
  /** In map order: configured parts, workspace parts, `repo`, `docs`. */
  readonly nodes: readonly SystemNode[];
  /** Owning folders, longest first. */
  readonly dirs: readonly DirOwner[];
  readonly workspaces: readonly Workspace[];
}

export interface Workspace {
  readonly dir: string;
  readonly name: string;
  readonly deps: readonly string[];
}

interface DirOwner {
  readonly dir: string;
  readonly owner: string;
  readonly perChild: boolean;
  readonly configured: boolean;
  readonly workspace: boolean;
}

export interface SystemGraph {
  readonly nodes: readonly SystemNode[];
  readonly edges: readonly Edge[];
}

interface SystemNode {
  readonly id: string;
  readonly label: string;
}

export interface Edge {
  readonly from: string;
  readonly to: string;
}

export interface Unit {
  readonly id: string;
  readonly label: string;
  readonly owner: string;
}
