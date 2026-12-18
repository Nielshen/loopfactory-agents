/**
 * Prompt text and eval cases as hashable units (docs/plan/evals.md, section 9.1).
 *
 * Which files are prompt text follows the plugin's own layout, read from
 * `.claude-plugin/plugin.json` the way Claude Code loads the plugin: skill
 * directories are `skills/` plus every path in the manifest's `skills`
 * field, agent directories `agents/` plus every directory in its `agents`
 * field (a `.md` entry there is one agent file). A skill is
 * `<skill dir>/<name>/…` and the target `skill:<name>`; an agent is
 * `<agent dir>/<name>.md` and the target `agent:<name>`. Any other file under
 * a skill or agent directory maps to no target, and `prompt-tdd` reports it.
 *
 * An opt-in plugin of the same marketplace (`.claude-plugin/marketplace.json`,
 * an entry whose `source` is a folder of this repo other than its root) is
 * prompt text too: its `skills/` and `agents/` plus the paths of its own
 * `.claude-plugin/plugin.json`, resolved under its folder. Its targets carry
 * the same `skill:<name>` and `agent:<name>` tags, so names stay unique across
 * the plugins of the marketplace.
 * `skills/in-progress/` holds skills that are not shipped (docs/plan/layout.md,
 * section 3; docs/plan/evals.md, 9.2): it is no prompt text and no target.
 *
 * The plugin's hooks (`hooks/`) hold the agents' report cap, so they count
 * as text of every agent: a hook file is part of each agent target's hash,
 * and a changed hook file changes every agent that exists. The tool guards
 * in `hooks/guards/` (the secret guard, its own `hooks.json` named by the
 * manifest) count into the hashes like any hook, but they are deterministic
 * and unit-tested, so `prompt-tdd` asks no eval case for them.
 *
 * A case is `evals/cases/<name>/`. A hash covers every file of the unit, by
 * path and content, either at a commit or in the working tree, so a record
 * goes stale when the text or the case changes after its run.
 */
import { createHash } from 'node:crypto';
import { isAbsolute, posix } from 'node:path';
import { exec, isRecord, repoFiles } from '../check/shared.ts';

export const CASES_DIR = 'evals/cases';
export const MANIFEST = '.claude-plugin/plugin.json';
const MARKETPLACE = '.claude-plugin/marketplace.json';
const DEFAULT_SKILLS = 'skills';
const DEFAULT_AGENTS = 'agents';
export const IN_PROGRESS = 'skills/in-progress';
/** The plugin's hooks: text of every agent target. */
export const HOOKS_DIR = 'hooks';
/** The plugin's tool guards: hook files, tested by unit tests, not by evals. */
export const GUARDS_DIR = 'hooks/guards/';

/** True for a path inside the layout: prompt text that `prompt-tdd` guards. */
export function isPromptText(path: string, layout: PluginLayout): boolean {
  if (notShipped(path)) return false;
  return layoutPaths(layout).some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

/**
 * The hash of every file of the given targets at `source`, with the hook
 * files when a target is an agent. Targets with no file there (a skill that
 * does not exist yet) contribute nothing, so the text of a new skill at the
 * base hashes to the empty set.
 */
export async function hashTargets(
  root: string,
  targets: readonly string[],
  source: Source,
): Promise<string> {
  const wanted = new Set(targets);
  const withHooks = targets.some((target) => target.startsWith('agent:'));
  const layout = await pluginLayout(root, source);
  const files = (
    await listFiles(root, source, [...layoutPaths(layout), HOOKS_DIR])
  ).filter((path) => {
    if (isHookFile(path)) return withHooks;
    const target = targetOf(path, layout);
    return target !== undefined && wanted.has(target);
  });
  return hashFiles(root, files, source, '');
}

/** Every agent target that has its file at `source`. */
export async function agentTargets(
  root: string,
  source: Source,
): Promise<string[]> {
  const layout = await pluginLayout(root, source);
  const targets = (await listFiles(root, source, layoutPaths(layout)))
    .map((path) => targetOf(path, layout))
    .filter((target) => target?.startsWith('agent:') === true);
  return unique(targets.filter((target) => target !== undefined)).toSorted();
}

/** True for a file of the plugin's hooks, which belong to every agent. */
export function isHookFile(path: string): boolean {
  return path.startsWith(`${HOOKS_DIR}/`);
}

/** True for a file of the plugin's tool guards, which need no eval case. */
export function isGuardFile(path: string): boolean {
  return path.startsWith(GUARDS_DIR);
}

/**
 * The opt-in plugins of `layout` that hold a file of one of `targets` at
 * `source`: the ones a case tagged with those targets loads beside the root
 * plugin.
 */
export async function targetPlugins(
  root: string,
  targets: readonly string[],
  source: Source,
): Promise<string[]> {
  const layout = await pluginLayout(root, source);
  if (layout.pluginDirs.length === 0) return [];
  const wanted = new Set(targets);
  const files = (await listFiles(root, source, layoutPaths(layout))).filter(
    (path) => {
      const target = targetOf(path, layout);
      return target !== undefined && wanted.has(target);
    },
  );
  return layout.pluginDirs.filter((dir) =>
    files.some((path) => path.startsWith(`${dir}/`)),
  );
}

/**
 * The skill and agent locations at `source`, defaults included: the root
 * plugin's and those of every opt-in plugin the marketplace lists.
 */
export async function pluginLayout(
  root: string,
  source: Source,
): Promise<PluginLayout> {
  const own = layoutOf(await readJson(root, MANIFEST, source));
  const extra = await Promise.all(
    (await optInPlugins(root, source)).map(async (plugin) =>
      layoutOf(
        await readJson(root, `${plugin.dir}/${MANIFEST}`, source),
        plugin.dir,
      ),
    ),
  );
  return {
    skillDirs: unique([...own.skillDirs, ...extra.flatMap((l) => l.skillDirs)]),
    agentDirs: unique([...own.agentDirs, ...extra.flatMap((l) => l.agentDirs)]),
    agentFiles: unique([
      ...own.agentFiles,
      ...extra.flatMap((l) => l.agentFiles),
    ]),
    pluginDirs: unique(extra.flatMap((l) => l.pluginDirs)),
  };
}

/**
 * The names of every plugin at `source`: the root manifest's (default
 * `loopfactory`), then each opt-in plugin's, its manifest name or else the
 * marketplace entry's.
 */
export async function pluginNames(
  root: string,
  source: Source,
): Promise<string[]> {
  const nameOf = (manifest: unknown): string | undefined =>
    isRecord(manifest) && typeof manifest.name === 'string'
      ? manifest.name
      : undefined;
  const names = [
    nameOf(await readJson(root, MANIFEST, source)) ?? 'loopfactory',
  ];
  for (const plugin of await optInPlugins(root, source)) {
    const name =
      nameOf(await readJson(root, `${plugin.dir}/${MANIFEST}`, source)) ??
      plugin.name;
    if (name !== undefined) names.push(name);
  }
  return unique(names);
}

/**
 * The layout a parsed manifest declares, beside the default directories; for
 * an opt-in plugin, every path under its folder `dir`.
 */
export function layoutOf(manifest: unknown, dir = ''): PluginLayout {
  const under = (path: string): string =>
    dir === '' ? path : path === '' ? dir : `${dir}/${path}`;
  const field = (key: string): string[] => {
    const value = isRecord(manifest) ? manifest[key] : undefined;
    const list =
      typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
    return list
      .filter((item) => typeof item === 'string')
      .map((item) => under(normalizePath(item)));
  };
  const agents = field('agents');
  return {
    skillDirs: unique([under(DEFAULT_SKILLS), ...field('skills')]),
    agentDirs: unique([
      under(DEFAULT_AGENTS),
      ...agents.filter((path) => !path.endsWith('.md')),
    ]),
    agentFiles: unique(agents.filter((path) => path.endsWith('.md'))),
    pluginDirs: dir === '' ? [] : [dir],
  };
}

/** Every directory or file of the layout: what a plugin snapshot and `prompt-tdd` cover. */
export function layoutPaths(layout: PluginLayout): string[] {
  return unique([
    ...layout.skillDirs,
    ...layout.agentDirs,
    ...layout.agentFiles,
  ]);
}

/**
 * The target a repo path belongs to under `layout`, `undefined` for a path
 * outside any skill or agent. The deepest matching skill directory wins.
 */
export function targetOf(
  path: string,
  layout: PluginLayout,
): string | undefined {
  if (notShipped(path)) return undefined;
  if (layout.agentFiles.includes(path)) return `agent:${baseName(path)}`;
  const skillDir = layout.skillDirs
    .filter((dir) => path.startsWith(`${dir}/`))
    .toSorted((a, b) => b.length - a.length)[0];
  if (skillDir !== undefined) {
    const parts = path.slice(skillDir.length + 1).split('/');
    const name = parts[0];
    if (parts.length >= 2 && name !== undefined && name !== '')
      return `skill:${name}`;
    return undefined;
  }
  for (const dir of layout.agentDirs) {
    const rest = path.startsWith(`${dir}/`)
      ? path.slice(dir.length + 1)
      : undefined;
    if (rest !== undefined && !rest.includes('/') && rest.endsWith('.md'))
      return `agent:${baseName(rest)}`;
  }
  return undefined;
}

/** The hash of every file of a case directory, by path relative to the case. */
export async function hashCase(
  root: string,
  name: string,
  source: Source = WORKTREE,
): Promise<string> {
  const dir = `${CASES_DIR}/${name}/`;
  const files = (await listFiles(root, source, [dir])).filter((path) =>
    path.startsWith(dir),
  );
  return hashFiles(root, files, source, dir);
}

/** Every case directory that holds a `case.yaml`, by name. */
export async function caseNames(
  root: string,
  source: Source = WORKTREE,
): Promise<string[]> {
  const files = await listFiles(root, source, [CASES_DIR]);
  const names = files
    .map((path) => /^evals\/cases\/([^/]+)\/case\.yaml$/.exec(path)?.[1])
    .filter((name) => name !== undefined);
  return [...new Set(names)].toSorted();
}

export const WORKTREE: Source = { kind: 'worktree' };

export function atCommit(commit: string): Source {
  return { kind: 'commit', commit };
}

async function listFiles(
  root: string,
  source: Source,
  prefixes: readonly string[],
): Promise<string[]> {
  if (source.kind === 'worktree') {
    const files = await repoFiles(root);
    return files.filter((path) =>
      prefixes.some((prefix) => path.startsWith(prefix)),
    );
  }
  const listed = await exec(
    [
      'git',
      'ls-tree',
      '-r',
      '-z',
      '--name-only',
      source.commit,
      '--',
      ...prefixes,
    ],
    { cwd: root },
  );
  if (listed.code !== 0)
    throw new Error(`git ls-tree failed: ${listed.stderr.trim()}`);
  return listed.stdout
    .split('\0')
    .filter((path) => path !== '')
    .toSorted();
}

async function hashFiles(
  root: string,
  files: readonly string[],
  source: Source,
  strip: string,
): Promise<string> {
  const hash = createHash('sha256');
  for (const path of [...files].toSorted()) {
    const content = (await readAt(root, path, source)) ?? '';
    const contentHash = createHash('sha256').update(content).digest('hex');
    hash.update(`${path.slice(strip.length)}\0${contentHash}\n`);
  }
  return hash.digest('hex');
}

/**
 * The marketplace's plugins that live in a folder of this repo other than
 * its root, by folder and entry name.
 */
async function optInPlugins(
  root: string,
  source: Source,
): Promise<{ dir: string; name: string | undefined }[]> {
  const marketplace = await readJson(root, MARKETPLACE, source);
  const entries =
    isRecord(marketplace) && Array.isArray(marketplace.plugins)
      ? marketplace.plugins
      : [];
  const plugins: { dir: string; name: string | undefined }[] = [];
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.source !== 'string') continue;
    const dir = normalizePath(posix.normalize(entry.source));
    if (dir === '' || dir === '.' || dir.startsWith('..') || isAbsolute(dir))
      continue;
    plugins.push({
      dir,
      name: typeof entry.name === 'string' ? entry.name : undefined,
    });
  }
  return plugins;
}

/** A JSON file at `source`, `{}` when it does not exist; red when it is no JSON. */
async function readJson(
  root: string,
  path: string,
  source: Source,
): Promise<unknown> {
  const text = await readAt(root, path, source);
  if (text === undefined) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${path} is not JSON`);
  }
}

/** The content of one file at `source`, `undefined` when it does not exist there. */
async function readAt(
  root: string,
  path: string,
  source: Source,
): Promise<string | undefined> {
  if (source.kind === 'worktree') {
    const file = Bun.file(`${root}/${path}`);
    return (await file.exists()) ? file.text() : undefined;
  }
  const shown = await exec(['git', 'show', `${source.commit}:${path}`], {
    cwd: root,
  });
  return shown.code === 0 ? shown.stdout : undefined;
}

/** A path under `skills/in-progress/`: a skill that is not shipped. */
function notShipped(path: string): boolean {
  return path === IN_PROGRESS || path.startsWith(`${IN_PROGRESS}/`);
}

function normalizePath(path: string): string {
  return path.replace(/^\.\//, '').replace(/\/+$/, '');
}

function baseName(path: string): string {
  return (path.split('/').at(-1) ?? path).slice(0, -'.md'.length);
}

function unique(items: readonly string[]): string[] {
  return [...new Set(items)];
}

/** Where the plugin's skills and agents live, as repo-relative paths. */
export interface PluginLayout {
  readonly skillDirs: readonly string[];
  readonly agentDirs: readonly string[];
  readonly agentFiles: readonly string[];
  /** The folders of the opt-in plugins, e.g. `plugins/startup`; none for the root alone. */
  readonly pluginDirs: readonly string[];
}

export type Source =
  | { readonly kind: 'worktree' }
  | { readonly kind: 'commit'; readonly commit: string };
