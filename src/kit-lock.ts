/**
 * What a copy of a kit template records and keeps, in the format the kit's
 * `lf-kit update` and `lf-kit verify` read (loopfactory-kit,
 * `packages/kit-update/src/lock.ts`, task K14):
 *
 * - `kit.lock`: the template, repository, path, version and commit, `app`
 *   when the copy has another name than the template, the hash of each
 *   template file the copy holds as the kit ships it, and which of them
 *   are executable. Keys in that order, files and executables sorted,
 *   two-space JSON and a newline: what K14's `formatLock` writes.
 * - `kit.lock.template`: the template's own part of the lock (template,
 *   repository, path, version). It is never copied.
 * - `PROTECTED`: the template's protected core, one path per line, `#`
 *   starts a comment, a path that ends in `/` is a directory with every
 *   file below it. `PROTECTED` itself is always protected.
 *
 * And the rename of a copy (`renamed`).
 */
import { createHash } from 'node:crypto';
import { isRecord } from './check/shared.ts';

export const LOCK_FILE = 'kit.lock';
export const LOCK_TEMPLATE_FILE = 'kit.lock.template';
export const PROTECTED_FILE = 'PROTECTED';
/** The version of a template without a `kit.lock.template`. */
export const UNRELEASED = 'unreleased';

const NAME = /^[a-z][a-z0-9-]*$/u;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/u;
const VERSION = /^[\w.+-]{1,64}$/u;
const TEMPLATE_PATH = /^[\w.-]+(?:\/[\w.-]+)*$/u;

/** A `kit.lock.template`, or a string that says what is wrong with it. */
export function parseLockTemplate(text: string): LockTemplate | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return `${LOCK_TEMPLATE_FILE} is not JSON`;
  }
  if (!isRecord(value)) return `${LOCK_TEMPLATE_FILE} is not an object`;
  const { template, repository, path, version } = value;
  if (typeof template !== 'string' || !NAME.test(template))
    return `${LOCK_TEMPLATE_FILE}: template is not a kebab-case name`;
  if (typeof repository !== 'string' || !REPOSITORY.test(repository))
    return `${LOCK_TEMPLATE_FILE}: repository is not owner/name`;
  if (
    typeof path !== 'string' ||
    !TEMPLATE_PATH.test(path) ||
    !isSafePath(path)
  )
    return `${LOCK_TEMPLATE_FILE}: path is not a relative directory`;
  if (typeof version !== 'string' || !VERSION.test(version))
    return `${LOCK_TEMPLATE_FILE}: version is not a version`;
  return { template, repository, path, version };
}

/** `kit.lock`'s text: the keys in K14's order, sorted files and executables, `app` only when it is not the template. */
export function formatLock(lock: KitLock): string {
  const files = Object.fromEntries(
    Object.entries(lock.files).toSorted(([a], [b]) => compare(a, b)),
  );
  const executable = [...(lock.executable ?? [])].toSorted(compare);
  return `${JSON.stringify(
    {
      template: lock.template,
      repository: lock.repository,
      path: lock.path,
      version: lock.version,
      commit: lock.commit,
      ...(lock.app === undefined || lock.app === lock.template
        ? {}
        : { app: lock.app }),
      files,
      ...(executable.length === 0 ? {} : { executable }),
    },
    undefined,
    2,
  )}\n`;
}

/**
 * The entries of a `PROTECTED` file, or a string naming its first bad
 * line: a path that could leave the copy.
 */
export function parseProtected(text: string): string[] | string {
  const entries: string[] = [];
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.replace(/#.*$/u, '').trim();
    if (line === '') continue;
    if (!isSafePath(line.endsWith('/') ? line.slice(0, -1) : line))
      return `${PROTECTED_FILE}:${index + 1}: ${JSON.stringify(line)} is not a path inside the copy`;
    entries.push(line);
  }
  return entries;
}

/** Whether `path` is in the protected core of `entries`; `PROTECTED` itself always is. */
export function isProtected(path: string, entries: readonly string[]): boolean {
  return (
    path === PROTECTED_FILE ||
    entries.some((entry) =>
      entry.endsWith('/') ? path.startsWith(entry) : path === entry,
    )
  );
}

/**
 * A relative, `/`-separated path that stays below the directory it is
 * joined to: no empty, `.` or `..` part, no backslash, no control
 * character, no part that names git's own directory in any case.
 */
function isSafePath(path: string): boolean {
  if (path.length === 0 || path.length > 4096) return false;
  // oxlint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/[\\\u0000-\u001F\u007F]/u.test(path)) return false;
  return path
    .split('/')
    .every(
      (part) =>
        part !== '' &&
        part !== '.' &&
        part !== '..' &&
        part.toLowerCase() !== '.git',
    );
}

/**
 * `text` with the template's app name `from` replaced by `app`, in one
 * pass: a replacement is never read again, so a name that holds the
 * template's (`portal` to `acme-portal` or `portal-admin`) is not renamed
 * twice. The rules:
 *
 * - An occurrence is a name only when no letter or digit touches it: a
 *   name it begins or ends (`portal-api`, `portal_domain`, `admin-portal`,
 *   `portal.example.com`) is renamed, a word it is part of (`portals`,
 *   `myportal`) is not.
 * - The kebab form (`wasm-app`) takes the app's kebab name, the snake form
 *   (`wasm_app`) its snake name.
 * - A name without a hyphen has one form for both. It takes the snake name
 *   where it is part of a Rust identifier or path, with `_` before or after
 *   it or `::` after it, and where it names cargo's component (`.wasm`
 *   after it), and the kebab name everywhere else: `use portal_api::Seq`
 *   gives `use acme_portal_api::Seq`, `name = "portal"` gives
 *   `name = "acme-portal"`.
 */
export function renamed(text: string, from: string, app: string): string {
  if (from === app) return text;
  const snake = from.replaceAll('-', '_');
  const appSnake = app.replaceAll('-', '_');
  const name = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${escaped(from)}|${escaped(snake)})(?![\\p{L}\\p{N}])`,
    'gu',
  );
  return text.replace(name, (match: string, offset: number) => {
    if (match !== from) return appSnake;
    if (from !== snake) return app;
    return snakeUse(text, offset, match.length) ? appSnake : app;
  });
}

/** Whether the name at `start` in `text` is part of a snake identifier, a Rust path or a `.wasm` name. */
function snakeUse(text: string, start: number, length: number): boolean {
  const after = text.slice(start + length, start + length + 6);
  return (
    text[start - 1] === '_' ||
    text.slice(Math.max(0, start - 2), start) === '::' ||
    after.startsWith('_') ||
    after.startsWith('::') ||
    /^\.wasm(?![\p{L}\p{N}])/u.test(after)
  );
}

function escaped(name: string): string {
  return name.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

function compare(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export interface KitLock extends LockTemplate {
  readonly commit: string;
  /** The copy's name, when it is not the template's. */
  readonly app?: string;
  /** Each template file the copy holds as the kit ships it, by path: its sha256. */
  readonly files: Readonly<Record<string, string>>;
  readonly executable?: readonly string[];
}

/** `kit.lock.template`: the fields of the lock a template knows about itself. */
export interface LockTemplate {
  readonly template: string;
  readonly repository: string;
  readonly path: string;
  readonly version: string;
}
