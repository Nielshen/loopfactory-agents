/**
 * What a session costs before the first prompt (docs/plan/self-improvement.md,
 * section 10): every skill's listing line, every agent's and command's
 * listing line, and the memory files (`AGENTS.md`, `CLAUDE.md`) of the app,
 * counted in characters. Pure code: it reads files and calls no model.
 *
 * The plugin side follows `.claude-plugin/plugin.json` the way the eval
 * targets do (`src/eval/targets.ts`): skill directories `skills/` plus the
 * manifest's `skills` paths, agent directories `agents/` plus its `agents`
 * paths, command directories `commands/` plus its `commands` paths; each
 * item is listed as `loopfactory:<name>`. The app side is its
 * `.claude/skills`, `.claude/agents` and `.claude/commands`, listed by bare
 * name, and its root `AGENTS.md` and `CLAUDE.md` in full. A listing line is
 * `- <name>: <description>` (a skill's `when_to_use` appended): close to
 * what Claude Code shows, not byte for byte. A skill without a description
 * is listed with the first non-empty line of its body, as Claude Code does.
 * A frontmatter that is not valid YAML is counted the way Claude Code reads
 * it (`../frontmatter.ts`: values quoted on a retry) and carries a
 * `problem`, which the `context-budget` rule reports: Claude Code may misread
 * it, and other tools may not repair it at all. A skill Claude Code reads
 * as `disable-model-invocation` true is left out: only the owner invokes it,
 * and Claude Code keeps its description out of context.
 *
 * Tokens are an estimate: characters divided by `CHARS_PER_TOKEN`. Claude's
 * tokenizer is not published, and an exact count needs the `count_tokens`
 * API and a key, which `check` must not need. Anthropic's published rule of
 * thumb is about 3.5 characters of English per token; the tokenizer since
 * Opus 4.7 uses up to 1.35 times as many tokens for the same text, so 3 sits
 * between the two and errs high. The budget is in characters, so the ratio
 * changes only the printed estimate, never the result of `check`.
 */
import { readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isRecord } from '../check/shared.ts';
import { readFrontmatter } from '../frontmatter.ts';
import { configSection } from '../harness-config.ts';

const CHARS_PER_TOKEN = 3;
const BUDGET_KEY = 'contextBudget';
const MANIFEST = '.claude-plugin/plugin.json';
const PLUGIN_ROOT = resolve(import.meta.dir, '..', '..');
const FIXTURE_APP = join(PLUGIN_ROOT, 'src/context/fixtures/app');
const IN_PROGRESS = 'skills/in-progress';
const MEMORY_FILES = ['AGENTS.md', 'CLAUDE.md'];

/**
 * The plugin is the loopfactory package this code runs from (in a product:
 * the pinned one). The app is the repo at `root`, except in the harness repo
 * itself, which measures the fixture app instead.
 */
export async function contextDirs(root: string): Promise<ContextDirs> {
  const own = (await realpath(root)) === (await realpath(PLUGIN_ROOT));
  return { plugin: PLUGIN_ROOT, app: own ? FIXTURE_APP : root };
}

/** Every item of the baseline, largest first. */
export async function measureContext(
  dirs: ContextDirs,
): Promise<ContextItem[]> {
  const manifest = await readManifest(dirs.plugin);
  const prefix = `${typeof manifest.name === 'string' ? manifest.name : 'loopfactory'}:`;
  const items = [
    ...(await skills(dirs.plugin, manifestDirs(manifest, 'skills'), prefix)),
    ...(await listed(
      dirs.plugin,
      manifestDirs(manifest, 'agents'),
      'agent',
      prefix,
    )),
    ...(await listed(
      dirs.plugin,
      manifestDirs(manifest, 'commands'),
      'command',
      prefix,
    )),
    ...(await skills(dirs.app, ['.claude/skills'], '')),
    ...(await listed(dirs.app, ['.claude/agents'], 'agent', '')),
    ...(await listed(dirs.app, ['.claude/commands'], 'command', '')),
    ...(await memory(dirs.app)),
  ];
  return items.toSorted(
    (a, b) => b.chars - a.chars || a.name.localeCompare(b.name),
  );
}

export function totalChars(items: readonly ContextItem[]): number {
  return items.reduce((sum, item) => sum + item.chars, 0);
}

export function estimateTokens(chars: number): number {
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

/**
 * The `contextBudget` of `harness.config.ts` in characters, `undefined` when
 * it is not set; throws when it is not a positive whole number.
 */
export async function readBudget(root: string): Promise<number | undefined> {
  const budget = await configSection(root, BUDGET_KEY);
  if (budget === undefined) return undefined;
  if (typeof budget !== 'number' || !Number.isInteger(budget) || budget <= 0)
    throw new Error(
      `harness.config.ts: ${BUDGET_KEY} must be a positive whole number of characters`,
    );
  return budget;
}

async function readManifest(plugin: string): Promise<Record<string, unknown>> {
  const file = Bun.file(join(plugin, MANIFEST));
  if (!(await file.exists())) return {};
  const parsed: unknown = JSON.parse(await file.text());
  return isRecord(parsed) ? parsed : {};
}

/** The default directory plus every directory the manifest field names. */
function manifestDirs(
  manifest: Record<string, unknown>,
  key: string,
): string[] {
  const value = manifest[key];
  const list =
    typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
  const paths = list
    .filter((item) => typeof item === 'string')
    .map((path) => path.replace(/^\.\//, '').replace(/\/+$/, ''));
  return [...new Set([key, ...paths])];
}

async function skills(
  root: string,
  dirs: readonly string[],
  prefix: string,
): Promise<ContextItem[]> {
  const items: ContextItem[] = [];
  for (const dir of dirs) {
    if (dir === IN_PROGRESS) continue;
    for (const name of await entries(join(root, dir))) {
      const path = join(dir, name, 'SKILL.md');
      const file = Bun.file(join(root, path));
      if (!(await file.exists())) continue;
      const source = await file.text();
      const { meta, problem } = frontmatter(source);
      if (ownerInvoked(meta['disable-model-invocation'])) continue;
      const extra = text(meta.when_to_use);
      const description = [text(meta.description) || firstLine(source), extra]
        .filter((part) => part !== '')
        .join(' ');
      items.push(
        item(
          'skill',
          `${prefix}${text(meta.name) || name}`,
          description,
          path,
          problem,
        ),
      );
    }
  }
  return items;
}

/** Agents or commands: one `.md` file each, by file name. */
async function listed(
  root: string,
  dirs: readonly string[],
  kind: 'agent' | 'command',
  prefix: string,
): Promise<ContextItem[]> {
  const items: ContextItem[] = [];
  for (const dir of dirs) {
    const paths = dir.endsWith('.md')
      ? [dir]
      : (await entries(join(root, dir)))
          .filter((name) => name.endsWith('.md'))
          .map((name) => join(dir, name));
    for (const path of paths) {
      const file = Bun.file(join(root, path));
      if (!(await file.exists())) continue;
      const { meta, problem } = frontmatter(await file.text());
      const fileName = (path.split('/').at(-1) ?? path).slice(0, -3);
      const name = kind === 'agent' ? text(meta.name) || fileName : fileName;
      items.push(
        item(kind, `${prefix}${name}`, text(meta.description), path, problem),
      );
    }
  }
  return items;
}

async function memory(app: string): Promise<ContextItem[]> {
  const items: ContextItem[] = [];
  for (const name of MEMORY_FILES) {
    const file = Bun.file(join(app, name));
    if (!(await file.exists())) continue;
    items.push({
      kind: 'memory',
      name,
      path: name,
      chars: (await file.text()).length,
    });
  }
  return items;
}

function item(
  kind: ContextItem['kind'],
  name: string,
  description: string,
  path: string,
  problem: string | undefined,
): ContextItem {
  const line = description === '' ? `- ${name}` : `- ${name}: ${description}`;
  return {
    kind,
    name,
    path,
    chars: line.length,
    ...(problem === undefined ? {} : { problem }),
  };
}

/**
 * The frontmatter as Claude Code reads it, empty when even its repair fails,
 * with a `problem` when the YAML as written does not parse.
 */
function frontmatter(source: string): Frontmatter {
  const read = readFrontmatter(source);
  return {
    meta: read.meta ?? {},
    ...(read.error === undefined
      ? {}
      : {
          problem: `frontmatter is not valid YAML (${read.error}); Claude Code may misread it: quote a value that holds ": "`,
        }),
  };
}

/** The first non-empty line after the frontmatter. */
function firstLine(source: string): string {
  return (
    readFrontmatter(source)
      .body.split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line !== '') ?? ''
  );
}

interface Frontmatter {
  readonly meta: Record<string, unknown>;
  readonly problem?: string;
}

/** True as Claude Code reads the flag: `true`, or 1, true, yes or on. */
function ownerInvoked(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  return ['1', 'true', 'yes', 'on'].includes(
    String(value).toLowerCase().trim(),
  );
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

async function entries(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).toSorted();
  } catch {
    return [];
  }
}

export interface ContextDirs {
  /** The plugin's root, where `.claude-plugin/plugin.json` lies. */
  readonly plugin: string;
  /** The repo whose own skills, agents, commands and memory files count. */
  readonly app: string;
}

export interface ContextItem {
  readonly kind: 'skill' | 'agent' | 'command' | 'memory';
  /** As listed in a session: `loopfactory:<name>` for the plugin's items. */
  readonly name: string;
  /** The file it comes from, relative to the plugin or the app. */
  readonly path: string;
  readonly chars: number;
  /** Why its frontmatter was left out, when it was. */
  readonly problem?: string;
}
