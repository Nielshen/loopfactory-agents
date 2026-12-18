/**
 * The `interfaces` rule, modelled on `frozen`: an interface does not change
 * by accident. `interfaces` in `harness.config.ts` lists snapshot files,
 * each `{ snapshot, kind }`:
 *
 * - `routes`: JSON, `{ version?, routes: [{ method, path, request?,
 *   response?, roles?, … }] }` or the bare list. A route is keyed by method
 *   and path; its fields other than the roles and the prose (`summary`,
 *   `description`, `doc`) are its type; each role is an entry of its own.
 * - `ops`: JSON, `{ protocol? | version?, ops: [{ id, … }], errors?: [{
 *   code, … }], capabilities?: [name] }` (`ops.v1.json`). An op is keyed by
 *   `id`, its fields other than the prose and `status` are its type; error
 *   codes and capabilities are entries too.
 * - `wit`: the WIT world text (`component.wit.snapshot`). Each `import` and
 *   `export` line is an entry; `package x:y@1.2.0;` gives the version. An
 *   interface at a new version is a removal and an addition.
 * - `exports`: JSON, `{ version?, exports: { name: signature } }`: a
 *   package's exports and their types.
 *
 * A snapshot that differs from the base is listed as "interface changed",
 * and the pull request body needs an `Interface:` line saying what changed
 * (`interfaceProblems`). Within one version (the same major; `0.x` counts
 * its minor), a removed entry or a changed type is red and an added entry
 * passes; a new version may remove. A missing or unreadable snapshot is
 * red. Pure code: git and the files, and the body only when a snapshot
 * changed (from `LOOPFACTORY_PR_BODY_FILE`, the CI event or `gh`).
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { interfaceProblems } from '../handoff/body-check.ts';
import { prBody } from './pr-body.ts';
import { baseCommit, exec, isRecord, passed } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'interfaces';
export const INTERFACE_KINDS = ['routes', 'wit', 'ops', 'exports'] as const;
/** Fields that document an entry and are not part of its type. */
const PROSE = new Set(['summary', 'description', 'doc', 'docs', 'title']);
/** Entries a finding names before it says how many more there are. */
const NAMED = 8;

export async function checkInterfaces(
  root: string,
  snapshots: readonly InterfaceSnapshot[],
  env: Record<string, string | undefined>,
): Promise<RuleResult> {
  if (snapshots.length === 0) return passed(RULE);
  const base = await baseCommit(root, env);
  const notices: string[] =
    base === undefined
      ? ['no base branch found: snapshots not compared, only read']
      : [];
  const findings: Finding[] = [];
  const changed: string[] = [];
  for (const entry of snapshots) {
    const result = await compareSnapshot(root, entry, base);
    findings.push(...result.findings);
    notices.push(...result.notices);
    if (result.changed) changed.push(entry.snapshot);
  }
  if (changed.length === 0) return { rule: RULE, findings, notices };
  const body = await prBody(root, env);
  if (body === undefined)
    notices.push('no pull request body: the Interface: line is not checked');
  else
    findings.push(
      ...interfaceProblems(body.body, changed).map((message) => ({ message })),
    );
  return { rule: RULE, findings, notices };
}

/** One snapshot against its base: whether it changed, and what broke. */
async function compareSnapshot(
  root: string,
  entry: InterfaceSnapshot,
  base: string | undefined,
): Promise<Compared> {
  const { snapshot: file, kind } = entry;
  let text: string;
  try {
    text = await readFile(join(root, file), 'utf8');
  } catch {
    return {
      changed: false,
      notices: [],
      findings: [
        {
          file,
          message: `the ${kind} snapshot ${file} is missing: regenerate it, or drop its \`interfaces\` entry`,
        },
      ],
    };
  }
  const after = parsed(file, kind, text);
  if ('finding' in after)
    return { changed: false, notices: [], findings: [after.finding] };
  if (base === undefined) return { changed: false, notices: [], findings: [] };
  const before = await atBase(root, base, file);
  if (before === text) return { changed: false, notices: [], findings: [] };
  const notices = [`interface changed: ${file} (${kind})`];
  if (before === undefined) return { changed: true, notices, findings: [] };
  const old = parsed(file, kind, before);
  if ('finding' in old) {
    notices.push(`${file} could not be read at the base: not compared`);
    return { changed: true, notices, findings: [] };
  }
  return {
    changed: true,
    notices: [...notices, ...versionNotice(file, old.surface, after.surface)],
    findings: breaks(file, old.surface, after.surface),
  };
}

/** The file at the base; undefined when it did not exist there. */
async function atBase(
  root: string,
  base: string,
  file: string,
): Promise<string | undefined> {
  const shown = await exec(['git', 'show', `${base}:${file}`], { cwd: root });
  return shown.code === 0 ? shown.stdout : undefined;
}

function parsed(
  file: string,
  kind: InterfaceKind,
  text: string,
): { surface: Surface } | { finding: Finding } {
  try {
    return { surface: parseSnapshot(kind, text) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      finding: {
        file,
        message: `${file} is not a ${kind} snapshot: ${reason}`,
      },
    };
  }
}

function versionNotice(
  file: string,
  before: Surface,
  after: Surface,
): string[] {
  const from = versionLine(before.version);
  const to = versionLine(after.version);
  return from === to
    ? []
    : [
        `${file}: version ${before.version ?? '(none)'} → ${after.version ?? '(none)'}, removals allowed`,
      ];
}

/**
 * The removals and type changes between two surfaces of the same version;
 * none when the version moved.
 */
export function breaks(
  file: string,
  before: Surface,
  after: Surface,
): Finding[] {
  if (versionLine(before.version) !== versionLine(after.version)) return [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [key, type] of before.entries) {
    const now = after.entries.get(key);
    if (now === undefined) removed.push(key);
    else if (now !== type) changed.push(`${key}: ${type} → ${now}`);
  }
  const within = `within version ${after.version ?? '(none)'}`;
  return [
    ...(removed.length === 0
      ? []
      : [
          {
            file,
            message: `removed ${within}: ${named(removed)}. Keep them, or move to a new version`,
          },
        ]),
    ...(changed.length === 0
      ? []
      : [
          {
            file,
            message: `type changed ${within}: ${named(changed)}. Add a new entry instead, or move to a new version`,
          },
        ]),
  ];
}

/**
 * The version line a version belongs to: its major (`v1`, `1.4.0` → `1`),
 * or for `0.x` its minor (`0.3.2` → `0.3`); other text as it is.
 */
export function versionLine(version: string | undefined): string | undefined {
  if (version === undefined) return undefined;
  const match = /^v?(\d+)(?:\.(\d+))?/.exec(version.trim());
  if (match === null) return version.trim();
  const [, major = '', minor = '0'] = match;
  return major === '0' ? `0.${minor}` : major;
}

/** The entries of a snapshot by key, each with its type, and its version. */
export function parseSnapshot(kind: InterfaceKind, text: string): Surface {
  if (kind === 'wit') return witSurface(text);
  const json: unknown = JSON.parse(text);
  if (kind === 'routes') return routesSurface(json);
  if (kind === 'ops') return opsSurface(json);
  return exportsSurface(json);
}

function routesSurface(json: unknown): Surface {
  const routes = isRecord(json) ? json.routes : json;
  if (!Array.isArray(routes)) throw new Error('no `routes` list');
  const entries = new Map<string, string>();
  for (const route of routes) {
    if (
      !isRecord(route) ||
      typeof route.method !== 'string' ||
      typeof route.path !== 'string'
    )
      throw new Error('a route without a string `method` and `path`');
    const key = `${route.method.toUpperCase()} ${route.path}`;
    entries.set(key, typeOf(without(route, ['method', 'path', 'roles'])));
    for (const role of stringList(route.roles, `${key}: roles`))
      entries.set(`${key} role ${role}`, 'granted');
  }
  return { version: versionOf(json, 'version'), entries };
}

function opsSurface(json: unknown): Surface {
  if (!isRecord(json) || !Array.isArray(json.ops))
    throw new Error('no `ops` list');
  const entries = new Map<string, string>();
  for (const op of json.ops) {
    if (!isRecord(op) || typeof op.id !== 'string')
      throw new Error('an op without a string `id`');
    entries.set(`op ${op.id}`, typeOf(without(op, ['id', 'status'])));
  }
  for (const error of Array.isArray(json.errors) ? json.errors : []) {
    if (!isRecord(error) || typeof error.code !== 'string')
      throw new Error('an error without a string `code`');
    entries.set(`error ${error.code}`, typeOf(without(error, ['code'])));
  }
  for (const name of stringList(json.capabilities, 'capabilities'))
    entries.set(`capability ${name}`, 'provided');
  return {
    version: versionOf(json, 'protocol') ?? versionOf(json, 'version'),
    entries,
  };
}

function exportsSurface(json: unknown): Surface {
  if (!isRecord(json) || !isRecord(json.exports))
    throw new Error('no `exports` object');
  const entries = new Map<string, string>();
  for (const [name, type] of Object.entries(json.exports))
    entries.set(`export ${name}`, typeOf(type));
  return { version: versionOf(json, 'version'), entries };
}

/** `import`/`export` lines of a WIT world; `name: type` splits at the first `: `. */
function witSurface(text: string): Surface {
  const entries = new Map<string, string>();
  let version: string | undefined;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    const pkg = /^package\s+[^@;\s]+@([^;\s]+)\s*;$/.exec(line);
    if (pkg?.[1] !== undefined) version = pkg[1];
    const item = /^(import|export)\s+([^;]+?)\s*;$/.exec(line);
    if (item === null) continue;
    const [, direction = '', body = ''] = item;
    const split = body.indexOf(': ');
    const name = split === -1 ? body : body.slice(0, split);
    const type = split === -1 ? '' : body.slice(split + 2).trim();
    entries.set(`${direction} ${name}`, type);
  }
  return { version, entries };
}

function versionOf(json: unknown, key: string): string | undefined {
  if (!isRecord(json)) return undefined;
  const value = json[key];
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : undefined;
}

function stringList(value: unknown, where: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string'))
    throw new Error(`${where} is not a list of strings`);
  return value;
}

function without(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).filter(([key]) => !keys.includes(key)),
  );
}

/** A value as stable text, its prose fields left out and its keys sorted. */
function typeOf(value: unknown): string {
  return JSON.stringify(stable(value));
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stable(item));
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => !PROSE.has(key))
      .toSorted()
      .map((key) => [key, stable(value[key])]),
  );
}

function named(items: readonly string[]): string {
  const shown = items.slice(0, NAMED).join('; ');
  const more = items.length - NAMED;
  return more > 0 ? `${shown} and ${more} more` : shown;
}

/** One entry of `interfaces` in `harness.config.ts`. */
export interface InterfaceSnapshot {
  /** The snapshot file, repo-relative. */
  readonly snapshot: string;
  readonly kind: InterfaceKind;
}

export type InterfaceKind = (typeof INTERFACE_KINDS)[number];

/** What a snapshot promises: entries by key with their type, and its version. */
export interface Surface {
  readonly version: string | undefined;
  readonly entries: ReadonlyMap<string, string>;
}

interface Compared {
  readonly changed: boolean;
  readonly findings: Finding[];
  readonly notices: string[];
}
