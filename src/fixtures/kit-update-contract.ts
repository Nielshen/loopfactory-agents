/**
 * The contract of the kit's `lf-kit update` and `lf-kit verify`
 * (loopfactory-kit `packages/kit-update`, task K14, merged as dcf91ed),
 * written here from its documented format so the harness's tests do not
 * need the kit:
 *
 * - `parseLock`: what `lf-kit` accepts as `kit.lock`, and whether the
 *   text is the one K14's `formatLock` writes back byte for byte.
 * - `verify`: `lf-kit verify` over a copy's files in memory: each file of
 *   `PROTECTED` (and `PROTECTED` itself) has the hash `kit.lock` records,
 *   and a protected directory holds no file the lock does not list.
 * - `oneEachPass`: K14's `renamed` in its `one-pass` style, with which
 *   `lf-kit update` rebuilds the base of its merge: each kebab and snake
 *   occurrence of the template's name, also inside a word; a name without
 *   a hyphen always takes the kebab form.
 *
 * When K14's format changes, this file changes with it.
 */
import { createHash } from 'node:crypto';

const KIT_REPOSITORY = 'Nielshen/loopfactory-kit';
const NAME = /^[a-z][a-z0-9-]*$/u;
const KEYS = [
  'template',
  'repository',
  'path',
  'version',
  'commit',
  'app',
  'files',
  'executable',
];

export interface ContractLock {
  readonly template: string;
  readonly repository: string;
  readonly path: string;
  readonly version: string;
  readonly commit: string;
  readonly app?: string;
  readonly files: Readonly<Record<string, string>>;
  readonly executable?: readonly string[];
  /** Whether the text is what K14's `formatLock` writes for it. */
  readonly canonical: boolean;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafePath(path: string): boolean {
  if (path === '' || /[\\\u0000-\u001F\u007F]/u.test(path)) return false;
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

/** `kit.lock` as `lf-kit` reads it, or the reason it refuses it. */
export function parseLock(text: string): ContractLock | string {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) return 'not an object';
  const { template, version, commit, app, files, executable } = value;
  if (typeof template !== 'string' || !NAME.test(template)) return 'template';
  const repository = value.repository ?? KIT_REPOSITORY;
  if (
    typeof repository !== 'string' ||
    !/^[\w.-]+\/[\w.-]+$/u.test(repository)
  )
    return 'repository';
  const path = value.path ?? `templates/${template}`;
  if (
    typeof path !== 'string' ||
    !isSafePath(path) ||
    !/^[\w.-]+(?:\/[\w.-]+)*$/u.test(path)
  )
    return 'path';
  if (typeof version !== 'string' || !/^[\w.+-]{1,64}$/u.test(version))
    return 'version';
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/u.test(commit))
    return 'commit';
  if (app !== undefined && (typeof app !== 'string' || !NAME.test(app)))
    return 'app';
  if (!isRecord(files)) return 'files';
  for (const [name, hash] of Object.entries(files)) {
    if (!isSafePath(name) || name === 'kit.lock') return `files: ${name}`;
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/u.test(hash))
      return `files: the hash of ${name}`;
  }
  if (
    executable !== undefined &&
    (!Array.isArray(executable) ||
      !executable.every((name) => typeof name === 'string' && name in files))
  )
    return 'executable';
  return {
    ...(value as unknown as ContractLock),
    repository,
    path,
    canonical: text === canonical(value),
  };
}

/** K14's `formatLock`: its key order, `app` only when it is not the template, sorted files and executables. */
function canonical(value: Record<string, unknown>): string {
  const sorted = (keys: string[]) =>
    keys.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const files = value.files as Record<string, string>;
  const out: Record<string, unknown> = {};
  for (const key of KEYS) {
    if (value[key] === undefined) continue;
    if (key === 'app' && value.app === value.template) continue;
    if (key === 'files')
      out.files = Object.fromEntries(
        sorted(Object.keys(files)).map((name) => [name, files[name]]),
      );
    else if (key === 'executable') {
      const listed = sorted(value.executable as string[]);
      if (listed.length > 0) out.executable = listed;
    } else out[key] = value[key];
  }
  return `${JSON.stringify(out, undefined, 2)}\n`;
}

/** `lf-kit verify` over a copy's files; the problems, or the reason it cannot tell. */
export function verify(copy: ReadonlyMap<string, string>): string[] | string {
  const text = copy.get('kit.lock');
  if (text === undefined) return 'kit.lock is missing';
  const lock = parseLock(text);
  if (typeof lock === 'string') return lock;
  const listed = copy.get('PROTECTED');
  if (listed === undefined)
    return lock.files.PROTECTED === undefined
      ? []
      : ['PROTECTED: removed; kit.lock lists it'];
  const problems: string[] = [];
  if (lock.files.PROTECTED !== sha256(listed))
    problems.push("PROTECTED: differs from the kit's, or is not in kit.lock");
  const entries = listed
    .split('\n')
    .map((line) => line.replace(/#.*$/u, '').trim())
    .filter((line) => line !== '');
  const files = new Set<string>();
  for (const entry of entries) {
    if (!entry.endsWith('/')) {
      files.add(entry);
      continue;
    }
    const under = Object.keys(lock.files).filter((path) =>
      path.startsWith(entry),
    );
    if (under.length === 0)
      problems.push(`${entry}: protected, but kit.lock lists no file in it`);
    for (const path of under) files.add(path);
    for (const path of copy.keys())
      if (path.startsWith(entry) && lock.files[path] === undefined)
        problems.push(`${path}: added inside the protected core`);
  }
  for (const path of files) {
    const own = copy.get(path);
    if (lock.files[path] === undefined)
      problems.push(`${path}: protected, but not in kit.lock`);
    else if (own === undefined)
      problems.push(`${path}: removed from the protected core`);
    else if (sha256(own) !== lock.files[path])
      problems.push(`${path}: differs from the kit's`);
  }
  return problems.toSorted();
}

/** K14's `renamed` in its `one-pass` style. */
export function oneEachPass(text: string, from: string, app: string): string {
  if (from === app) return text;
  const forms = new Map([
    [from.replaceAll('-', '_'), app.replaceAll('-', '_')],
    [from, app],
  ]);
  return text.replace(
    new RegExp([...forms.keys()].join('|'), 'gu'),
    (match) => forms.get(match) ?? match,
  );
}
