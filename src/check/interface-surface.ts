/**
 * What an interface snapshot promises, for the `interfaces` rule
 * (`./interfaces.ts`): its entries by key, each with its type, and its
 * version. Parsing only; no file is read here.
 *
 * - `routes`: JSON, `{ version?, routes: [{ method, path, request?,
 *   response?, roles?, … }] }` or the bare list. A route is keyed by method
 *   and path, and each role is an entry of its own.
 * - `ops`: JSON, `{ protocol? | version?, ops: [{ id, … }], errors?: [{
 *   code, … }], capabilities?: [name] }` (`ops.v1.json`). An op is keyed by
 *   `id` (`status` is not part of its type); error codes and capabilities
 *   are entries too.
 * - `exports`: JSON, `{ version?, exports: { name: type } }`.
 * - `wit`: the WIT world text (`component.wit.snapshot`). Each `import`,
 *   `export` and `include` statement, and each name a `use` brings in, is an
 *   entry, also across lines; comments and feature gates (`@since(…)`,
 *   `@unstable(…)`, `@deprecated(…)`) are dropped. A statement that cannot
 *   be read (an inline interface with nested braces) is listed, never
 *   dropped in silence. Known gaps: keys are not scoped by world, so two
 *   worlds with the same item name share one entry. A name's `@version` keys it by its version line
 *   (`wasi:http/types@0.3.2` → `wasi:http/types@0.3`), so a bump within the
 *   line changes only the text and a move to another line is a removal and
 *   an addition. `package x:y@1.2.0;` gives the version. WIT is compared
 *   by these statements: an inline interface's body is its type, a named
 *   interface's functions are not read.
 *
 * In the JSON kinds the prose fields (`summary`, `description`, `doc`,
 * `docs`, `title`) are no part of a type. A field written as an object (a
 * response shape spelled out, field by field) is not a type of its own:
 * each of its fields is an entry, `<key> response.<field>`, so an added
 * field is an addition, not a type change; the snapshot cannot tell an
 * optional field from a required one.
 * A type named by a string is compared as that name.
 */
import { isRecord } from './shared.ts';

export const INTERFACE_KINDS = ['routes', 'wit', 'ops', 'exports'] as const;
/** Fields that document an entry and are not part of its type. */
const PROSE = new Set(['summary', 'description', 'doc', 'docs', 'title']);
/** A semantic version after `@` in a WIT name, and what follows it. */
const WIT_VERSION =
  /^(.*?)@(\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)(.*)$/;
/** A feature gate before a WIT item; the item is read without it. */
const WIT_GATE = /@(?:since|unstable|deprecated)\s*\([^)]*\)/g;
/** A keyword where a WIT statement starts: each must be read by `WIT_STATEMENT`. */
const WIT_KEYWORD =
  /(?<=(?:^|[;{}])\s*)(?:import|export|use|include)(?![\w-])/g;
/** Characters of an unread statement a notice quotes. */
const UNREAD_SHOWN = 60;
/**
 * A WIT statement: keyword, then text up to its `;`, or up to a flat
 * `{ … }` block (an inline interface, the names of a `use`).
 */
const WIT_STATEMENT =
  /(?<=(?:^|[;{}])\s*)(package|import|export|use|include)\s+([^;{}]*?)\s*(?:;|(\{[^{}]*\})\s*;?)/g;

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
    addEntries(entries, key, without(route, ['method', 'path', 'roles']));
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
    addEntries(entries, `op ${op.id}`, without(op, ['id', 'status']));
  }
  for (const error of Array.isArray(json.errors) ? json.errors : []) {
    if (!isRecord(error) || typeof error.code !== 'string')
      throw new Error('an error without a string `code`');
    addEntries(entries, `error ${error.code}`, without(error, ['code']));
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
    if (isRecord(type)) addEntries(entries, `export ${name}`, type);
    else entries.set(`export ${name}`, JSON.stringify(type));
  return { version: versionOf(json, 'version'), entries };
}

/**
 * The entry `key` with the fields of `record` that are not objects as its
 * type. An object field is spelled out: each of its fields is an entry of
 * its own (`key response.id`, `key response.page.next`), so a field added
 * to it is an addition.
 */
function addEntries(
  entries: Map<string, string>,
  key: string,
  record: Readonly<Record<string, unknown>>,
  path = '',
): void {
  const own: Record<string, unknown> = {};
  for (const field of Object.keys(record).toSorted()) {
    if (PROSE.has(field)) continue;
    const value = record[field];
    const at = path === '' ? field : `${path}.${field}`;
    if (isRecord(value)) addEntries(entries, key, value, at);
    else if (path === '') own[field] = value;
    else entries.set(`${key} ${at}`, JSON.stringify(value));
  }
  if (path === '') entries.set(key, JSON.stringify(own));
}

/**
 * The statements of a WIT text, comments and feature gates dropped; see
 * the module comment. A statement that starts with a keyword but cannot be
 * read (an inline interface with nested braces) is listed in `unread`.
 */
function witSurface(text: string): Surface {
  const code = text
    .replaceAll(/\/\*[\s\S]*?\*\//g, ' ')
    .replaceAll(/\/\/.*$/gm, '')
    .replaceAll(WIT_GATE, ' ')
    .replaceAll(/\s+/g, ' ');
  const entries = new Map<string, string>();
  const read = new Set<number>();
  let version: string | undefined;
  for (const match of code.matchAll(WIT_STATEMENT)) {
    const [, keyword = '', head = '', block = ''] = match;
    read.add(match.index);
    if (keyword === 'package') version ??= WIT_VERSION.exec(head)?.[2];
    else if (keyword === 'use') addUses(entries, head, block);
    else {
      const body = `${head}${block}`.trim();
      const split = body.indexOf(': ');
      const name = split === -1 ? body : body.slice(0, split);
      const type = split === -1 ? '' : body.slice(split + 2).trim();
      entries.set(`${keyword} ${witName(name.trim())}`, type);
    }
  }
  const unread = [...code.matchAll(WIT_KEYWORD)]
    .filter((match) => !read.has(match.index))
    .map((match) => code.slice(match.index, match.index + UNREAD_SHOWN).trim());
  return { version, entries, ...(unread.length === 0 ? {} : { unread }) };
}

/** One entry per name a `use` brings in: `use wasi:io/streams@0.2 input-stream`. */
function addUses(
  entries: Map<string, string>,
  head: string,
  block: string,
): void {
  const path = witName(head.trim().replace(/\.$/, ''));
  const names = block
    .slice(1, -1)
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  if (names.length === 0) entries.set(`use ${path}`, '');
  for (const name of names) entries.set(`use ${path} ${name}`, '');
}

/** A WIT name with its `@version` cut to the version line. */
function witName(name: string): string {
  const match = WIT_VERSION.exec(name);
  if (match === null) return name;
  const [, base = '', version = '', rest = ''] = match;
  return `${base}@${versionLine(version) ?? version}${rest}`;
}

/**
 * The version line a version belongs to: its major (`v1`, `1.4.0`, `01` →
 * `1`), or for `0.x` its minor (`0.3.2` → `0.3`); other text as it is.
 */
export function versionLine(version: string | undefined): string | undefined {
  if (version === undefined) return undefined;
  const match = /^v?(\d+)(?:\.(\d+))?/.exec(version.trim());
  if (match === null) return version.trim();
  const major = Number(match[1]);
  return major === 0 ? `0.${Number(match[2] ?? '0')}` : String(major);
}

/**
 * A version as written: a string, or a whole number. A number with a
 * fraction is refused, since JSON reads `0.10` as `0.1`.
 */
function versionOf(json: unknown, key: string): string | undefined {
  if (!isRecord(json)) return undefined;
  const value = json[key];
  if (typeof value === 'string') return value;
  if (typeof value !== 'number') return undefined;
  if (!Number.isInteger(value))
    throw new Error(
      `\`${key}\` ${value} is a number with a fraction: write the version as a string`,
    );
  return String(value);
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

export type InterfaceKind = (typeof INTERFACE_KINDS)[number];

/** What a snapshot promises: entries by key with their type, and its version. */
export interface Surface {
  readonly version: string | undefined;
  readonly entries: ReadonlyMap<string, string>;
  /** Statements that could not be read, so are not compared (WIT only). */
  readonly unread?: readonly string[];
}
