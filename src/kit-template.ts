/**
 * The kit template a shape starts from (docs/guides/wasm-app-architecture.md,
 * "new-app"): `new-app` renders the shape's pieces and copies the template of
 * `shapes/<shape>/kit.json` over them, at the commit pinned there, and writes
 * `kit.lock` with the template's name, version, commit and the hash of every
 * file it copied, so a later `lf-kit update` knows what the copy came from.
 *
 * The template supplies the app; the shape supplies the configuration:
 *
 * - The toolchains' configs (`rust-toolchain.toml`, `clippy.toml`,
 *   `deny.toml`, a member's `clippy.toml`, …) and `build.rs` are the closed
 *   set the shape owns. The template's copy is kept when it passes the
 *   `toolchain-config` comparison (a product may narrow or extend the lists
 *   that allow it) or, for `build.rs`, equals the shape's; otherwise the
 *   shape's copy replaces it, with a note. A config the template lacks comes
 *   from the shape.
 * - `package.json` and `.gitignore` are merged; every other shape file the
 *   template lacks and that the shape marks as a config of its Bun project
 *   (`web/tsconfig.json`, `web/oxlint.config.ts`, the project's
 *   `tsconfig.json`) comes from the shape. The shape's own sources go: the
 *   template brings its own.
 *
 * The template's protected core (its `PROTECTED`) wins over the shape:
 * those files stay the kit's, so `lf-kit verify` passes on a fresh copy.
 *
 * The template's own app name (`wasm-app`, `wasm_app`) is replaced by the
 * new app's in every file, in one pass (`renamed` in `src/kit-lock.ts`).
 * `kit.lock` takes its template, repository, path and version from the
 * template's `kit.lock.template`, which is not copied, and records `app`,
 * so `lf-kit update` renames the next version the same way. The copy
 * takes regular UTF-8 files and keeps their executable bit (through
 * `kit.lock`); it refuses a symbolic link, and a dependency on a package
 * of the kit's own workspace (`workspace:`), which cannot install outside
 * the kit.
 */
import {
  chmod,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, relative } from 'node:path';
import { exec, isRecord } from './check/shared.ts';
import { configDrift } from './check/toolchain-config.ts';
import { SHAPES_DIR } from './harness-facts.ts';
import {
  LOCK_FILE,
  LOCK_TEMPLATE_FILE,
  PROTECTED_FILE,
  UNRELEASED,
  formatLock,
  isProtected,
  parseLockTemplate,
  parseProtected,
  renamed,
  sha256,
} from './kit-lock.ts';
import type { LockTemplate } from './kit-lock.ts';
import { shapeDefinition } from './shape.ts';
import type { ShapeName } from './shape.ts';
import { mergeJson, mergeLines } from './stubs.ts';
import { toolchainById } from './toolchains/index.ts';
import type { Toolchain } from './toolchains/toolchain.ts';

const PIN_FILE = 'kit.json';
const BUILD_SCRIPT = 'build.rs';
/** Shape files a template without them takes from the shape: its Bun project's configs. */
const FILLED = ['tsconfig.json', 'web/tsconfig.json', 'web/oxlint.config.ts'];

/**
 * The shape's rendered project (`shaped`) with the shape's kit template
 * over it, fetched by `fetch` at its pin; as it is when the shape pins no
 * template. A string says why the template could not be copied.
 */
export async function withShapeKit(request: {
  readonly shape: ShapeName;
  readonly app: string;
  readonly shaped: Map<string, string>;
  readonly fetch: (pin: KitPin) => Promise<KitTemplate | string>;
}): Promise<KitCopy | string> {
  const { shape, app, shaped } = request;
  const pin = await kitPin(shape);
  if (pin === undefined) return { files: shaped, notes: [], kept: new Map() };
  const template = await request.fetch(pin);
  const copy =
    typeof template === 'string'
      ? template
      : withKitTemplate({ shape, app, pin, shaped, template });
  return typeof copy === 'string'
    ? `the kit template ${pin.repository}/${pin.path} at ${pin.commit.slice(0, 7)}: ${copy}`
    : copy;
}

/** The pin of a shape's kit template; undefined for a shape without one. */
export async function kitPin(shape: ShapeName): Promise<KitPin | undefined> {
  const text = await readFile(join(SHAPES_DIR, shape, PIN_FILE), 'utf8').catch(
    () => undefined,
  );
  if (text === undefined) return undefined;
  const pin = parseKitPin(text);
  if (pin === undefined)
    throw new Error(`shapes/${shape}/${PIN_FILE} is malformed`);
  return pin;
}

/**
 * A `kit.json`: a GitHub `owner/name`, a relative path without `.` or `..`,
 * a kebab-case template name, a version and a full commit; undefined
 * when any is not.
 */
export function parseKitPin(text: string): KitPin | undefined {
  const value: unknown = JSON.parse(text);
  if (
    !isRecord(value) ||
    typeof value.repository !== 'string' ||
    !/^[\w.-]+\/[\w.-]+$/u.test(value.repository) ||
    typeof value.path !== 'string' ||
    !/^[\w.-]+(?:\/[\w.-]+)*$/u.test(value.path) ||
    value.path.split('/').some((part) => part === '..' || part === '.') ||
    typeof value.name !== 'string' ||
    !/^[a-z][a-z0-9-]*$/u.test(value.name) ||
    typeof value.version !== 'string' ||
    typeof value.commit !== 'string' ||
    !/^[0-9a-f]{40}$/u.test(value.commit)
  )
    return undefined;
  return {
    repository: value.repository,
    path: value.path,
    name: value.name,
    version: value.version,
    commit: value.commit,
  };
}

/** The one repository a kit template is fetched from (`kit.json` must name it). */
export const KIT_REPOSITORY = 'Nielshen/loopfactory-kit';
/** Set to `1` to let a test fetch from the network. */
const NETWORK_GATE = 'LOOPFACTORY_NETWORK';
/** Set by the `bun test` preload (src/machine/test-preload.ts): a test is running. */
const UNDER_TEST = Symbol.for('loopfactory.under-test');
/**
 * The variables git gets from the caller: what it needs to reach GitHub
 * (a proxy, the CA bundle) and to run. No `GIT_*`: `GIT_CONFIG_*`,
 * `GIT_CONFIG_PARAMETERS` or `GIT_DIR` could point the fetch elsewhere.
 */
const PASSED_ENV = [
  'PATH',
  'HOME',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'SYSTEMROOT',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
];

/**
 * The template's files at the pinned commit, by template-relative path,
 * fetched with git into a temporary directory; a string says why not.
 * The only network access of the copy, and it is closed:
 *
 * - the repository must be `KIT_REPOSITORY`, fetched over https from GitHub;
 * - the pin must be a full 40-hex commit: git fetches that object, never a
 *   branch or a tag name, and the checked-out commit must equal the pin;
 * - it fails closed: nothing is fetched unless the caller passes
 *   `network: true`, which only `new-app`'s own defaults do and a test
 *   only with `LOOPFACTORY_NETWORK=1`;
 * - and as a second guard, in a test (the preload's `UNDER_TEST` mark, or
 *   NODE_ENV=test) nothing is fetched unless `LOOPFACTORY_NETWORK=1`.
 */
export async function fetchKitTemplate(
  pin: KitPin,
  request: {
    readonly network: boolean;
    readonly env: Readonly<Record<string, string | undefined>>;
  },
): Promise<KitTemplate | string> {
  if (pin.repository !== KIT_REPOSITORY)
    return `${pin.repository} is not the kit's repository (${KIT_REPOSITORY}); the template is fetched from there only`;
  if (!request.network)
    return 'the kit template is fetched only when the caller allows the network';
  const testing = UNDER_TEST in globalThis || process.env.NODE_ENV === 'test';
  if (testing && process.env[NETWORK_GATE] !== '1')
    return `a test fetches from the network only with ${NETWORK_GATE}=1`;
  return fetchCommit({
    url: `https://github.com/${pin.repository}.git`,
    protocol: 'https',
    commit: pin.commit,
    path: pin.path,
    env: request.env,
  });
}

/**
 * The files under `path` at `commit` of the repository at `url`. Git runs
 * without the user's and the system's config and with only the variables
 * of `PASSED_ENV` (no `url.*.insteadOf` or `GIT_DIR` can point it
 * elsewhere), with only `protocol` allowed, no HTTP redirect and no prompt.
 */
export async function fetchCommit(request: {
  readonly url: string;
  readonly protocol: 'https' | 'file';
  readonly commit: string;
  readonly path: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<KitTemplate | string> {
  if (!/^[0-9a-f]{40}$/u.test(request.commit))
    return `${request.commit} is not a full commit; the template is fetched at a pinned commit only`;
  const dir = await mkdtemp(join(tmpdir(), 'loopfactory-kit-'));
  try {
    return await fetchInto(dir, request);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function fetchInto(
  dir: string,
  request: Parameters<typeof fetchCommit>[0],
): Promise<KitTemplate | string> {
  const env = {
    ...Object.fromEntries(
      PASSED_ENV.flatMap((name) => {
        const value = request.env[name];
        return value === undefined ? [] : [[name, value]];
      }),
    ),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: request.protocol,
  };
  const git = [
    'git',
    '-c',
    'protocol.allow=never',
    '-c',
    'http.followRedirects=false',
  ];
  const steps = [
    [...git, 'init', '-q'],
    [
      ...git,
      'fetch',
      '-q',
      '--no-tags',
      '--depth',
      '1',
      request.url,
      request.commit,
    ],
    [...git, 'checkout', '-q', '--detach', 'FETCH_HEAD'],
  ];
  for (const command of steps) {
    const result = await exec(command, { cwd: dir, env });
    if (result.code !== 0)
      return `git ${command[git.length] ?? ''} failed: ${result.stderr.trim()}`;
  }
  const head = await exec([...git, 'rev-parse', 'HEAD'], { cwd: dir, env });
  if (head.stdout.trim() !== request.commit)
    return `the fetched commit ${head.stdout.trim() || '(none)'} is not the pin ${request.commit}`;
  return readTree(join(dir, request.path));
}

/**
 * The text files under `dir`, by relative path, and which are executable;
 * a string names a binary file or a symbolic link.
 */
export async function readTree(dir: string): Promise<KitTemplate | string> {
  if ((await lstat(dir)).isSymbolicLink())
    return 'the template directory is a symbolic link; the copy takes regular files only';
  const files = new Map<string, string>();
  const executable: string[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  for (const entry of entries.toSorted((a, b) =>
    join(a.parentPath, a.name).localeCompare(join(b.parentPath, b.name)),
  )) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(dir, path).split('\\').join('/');
    if (entry.isSymbolicLink())
      return `${name} is a symbolic link; the copy takes regular files only`;
    if (!entry.isFile()) continue;
    try {
      files.set(name, decoder.decode(await readFile(path)));
    } catch {
      return `${name} is not UTF-8 text; the copy takes text files only`;
    }
    if (((await lstat(path)).mode & 0o111) !== 0) executable.push(name);
  }
  return { files, executable };
}

/**
 * The project's files: the template's, renamed to `app`, over the shape's
 * configuration, and `kit.lock`. `notes` says which template config the
 * shape's copy replaced and why; `kept` holds the files of the template's
 * protected core as copied, which `relockKit` puts back after the
 * formatters.
 *
 * The template's `PROTECTED` core wins over the shape: a protected file
 * keeps the template's text in the copy and in `kit.lock`, also a config
 * of the closed set the shape would replace (`clippy.toml`, `deny.toml`),
 * and a shape file the template lacks stays out of a protected directory.
 * Else `lf-kit verify` fails on a fresh copy. The shape's comparison still
 * runs in `check` (`toolchain-config`); a protected config that does not
 * meet it gets a note here and a finding there, for the kit to fix.
 */
export function withKitTemplate(request: {
  readonly shape: ShapeName;
  readonly app: string;
  readonly pin: KitPin;
  readonly shaped: ReadonlyMap<string, string>;
  readonly template: KitTemplate;
}): KitCopy | string {
  const { shape, app, pin, shaped } = request;
  const source = templateSource(request);
  if (typeof source === 'string') return source;
  const { template, meta, core } = source;
  const files = new Map(template);
  const notes: string[] = [];
  for (const [path, text] of closedSet(shape, shaped, template)) {
    const own = template.get(path);
    const kept =
      own !== undefined &&
      (path === BUILD_SCRIPT
        ? own.replaceAll('\r\n', '\n') === text.replaceAll('\r\n', '\n')
        : passes(shape, path, text, own));
    if (kept) continue;
    if (own === undefined && path === BUILD_SCRIPT) continue;
    if (own !== undefined && isProtected(path, core)) {
      notes.push(
        `${path}: protected by the kit template, so its copy is kept, though it does not meet the shape's; check (toolchain-config) reports it until the kit's copy does`,
      );
      continue;
    }
    files.set(path, text);
    if (own !== undefined)
      notes.push(
        `${path}: the template's copy differs from the shape's; the shape's is used`,
      );
  }
  for (const path of FILLED) {
    const text = shaped.get(path);
    if (text !== undefined && !files.has(path)) files.set(path, text);
  }
  const manifest = shaped.get('package.json');
  if (manifest !== undefined)
    files.set(
      'package.json',
      mergeJson(manifest, files.get('package.json') ?? '{}'),
    );
  const ignored = shaped.get('.gitignore');
  if (ignored !== undefined)
    files.set('.gitignore', mergeLines(ignored, files.get('.gitignore') ?? ''));
  notes.push(...keepProtected(files, template, core));
  const executable = request.template.executable.filter(
    (path) => template.has(path) && files.get(path) === template.get(path),
  );
  const hashes = Object.fromEntries(
    [...template.keys()]
      .filter((path) => files.get(path) === template.get(path))
      .map((path) => [path, sha256(files.get(path) ?? '')]),
  );
  files.set(
    LOCK_FILE,
    formatLock({
      ...meta,
      commit: pin.commit,
      ...(app === meta.template ? {} : { app }),
      files: hashes,
      executable,
    }),
  );
  const kept = new Map(
    [...template].filter(([path]) => isProtected(path, core)),
  );
  return { files, notes, kept };
}

/**
 * The template's files renamed to `app`, without `kit.lock.template`; the
 * lock's fields from it; and the protected core of its `PROTECTED`. A
 * string says why the template cannot be copied.
 */
function templateSource(request: {
  readonly shape: ShapeName;
  readonly app: string;
  readonly pin: KitPin;
  readonly template: KitTemplate;
}):
  | {
      template: Map<string, string>;
      meta: LockTemplate;
      core: readonly string[];
    }
  | string {
  const { shape, app, pin } = request;
  const source = request.template.files;
  if (source.has(LOCK_FILE))
    return `the template holds a ${LOCK_FILE}; a copy's lock is new-app's to write`;
  const internal = kitWorkspaceDependencies(source);
  if (internal.length > 0) {
    const names = [...new Set(internal.map(({ name }) => name))];
    const uses = internal.map(
      ({ path, name, spec }) => `${path} depends on ${name} (${spec})`,
    );
    return `new-app cannot copy ${pin.path} yet: ${uses.join('; ')}, from the kit's own workspace, which installs only inside the kit. The fix is in the kit: publish ${names.join(', ')} to the registry or vendor ${names.length === 1 ? 'it' : 'them'} into ${pin.path}, then move the pin in shapes/${shape}/${PIN_FILE} to that commit`;
  }
  const meta = lockTemplate(source.get(LOCK_TEMPLATE_FILE), pin, shape);
  if (typeof meta === 'string') return meta;
  const template = new Map(
    [...source]
      .filter(([path]) => path !== LOCK_TEMPLATE_FILE)
      .map(([path, text]) => [path, renamed(text, pin.name, app)]),
  );
  const listed = template.get(PROTECTED_FILE);
  const core = listed === undefined ? [] : parseProtected(listed);
  if (typeof core === 'string') return core;
  return { template, meta, core };
}

/**
 * The lock's own fields: the template's `kit.lock.template`, which must
 * describe the pinned template, or without one the pin's, at version
 * `unreleased`. A pin whose version is not the template's is stale.
 */
function lockTemplate(
  text: string | undefined,
  pin: KitPin,
  shape: ShapeName,
): LockTemplate | string {
  const meta =
    text === undefined
      ? {
          template: pin.name,
          repository: pin.repository,
          path: pin.path,
          version: UNRELEASED,
        }
      : parseLockTemplate(text);
  if (typeof meta === 'string') return meta;
  if (
    meta.template !== pin.name ||
    meta.repository !== pin.repository ||
    meta.path !== pin.path
  )
    return `${LOCK_TEMPLATE_FILE} describes ${meta.template} in ${meta.repository}/${meta.path}, not the pinned ${pin.name} in ${pin.repository}/${pin.path}`;
  if (meta.version !== pin.version)
    return `shapes/${shape}/${PIN_FILE} names version ${pin.version}, but the template at its commit is ${meta.version}${text === undefined ? ` (it has no ${LOCK_TEMPLATE_FILE})` : ''}`;
  return meta;
}

/**
 * Puts the template's text back for each file of its protected core in
 * `files`, and drops a file the template lacks from a protected directory.
 * Returns a note for each change.
 */
function keepProtected(
  files: Map<string, string>,
  template: ReadonlyMap<string, string>,
  core: readonly string[],
): string[] {
  const notes: string[] = [];
  for (const [path, text] of files) {
    if (!isProtected(path, core)) continue;
    const own = template.get(path);
    if (own === undefined) {
      files.delete(path);
      notes.push(
        `${path}: inside the kit template's protected core, which does not hold it; the shape's is left out`,
      );
    } else if (own !== text) {
      files.set(path, own);
      notes.push(
        `${path}: protected by the kit template, so its copy is kept, not the shape's`,
      );
    }
  }
  return notes;
}

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];

/** Each dependency a template's `package.json` takes from the kit's own workspace. */
function kitWorkspaceDependencies(
  files: ReadonlyMap<string, string>,
): { path: string; name: string; spec: string }[] {
  return [...files]
    .filter(([path]) => posix.basename(path) === 'package.json')
    .flatMap(([path, text]) => {
      const manifest: unknown = JSON.parse(text);
      if (!isRecord(manifest)) return [];
      return DEPENDENCY_FIELDS.flatMap((field) => {
        const deps = manifest[field];
        if (!isRecord(deps)) return [];
        return Object.entries(deps).flatMap(([name, spec]) =>
          typeof spec === 'string' && spec.startsWith('workspace:')
            ? [{ path, name, spec }]
            : [],
        );
      });
    });
}

/**
 * After new-app's formatters: `relockKit` on the project at `at` of the
 * repo in `root`, with the files of the protected core new-app wrote as
 * the template has them. Returns a note for each other protected file and
 * for each one put back. A protected file the repo's base merges into (an
 * own repo's `.gitignore` or `package.json`) keeps the merge, which the
 * repo needs, and one new-app leaves out (`--into` leaves out the
 * project's `package.json`) stays out; `lf-kit verify` reports both until
 * the kit's version is what the repo needs.
 */
export async function relockCopy(
  root: string,
  at: string,
  copy: WrittenCopy,
): Promise<string[]> {
  const notes: string[] = [];
  const kept = new Map<string, string>();
  for (const [path, text] of copy.kept) {
    const own = copy.files.get(at === '.' ? path : `${at}/${path}`);
    if (own === text) kept.set(path, text);
    else
      notes.push(
        `${path}: protected by the kit template, but ${own === undefined ? 'not written here' : "merged with the repo's base"}; lf-kit verify reports it until the kit's version needs no change`,
      );
  }
  for (const path of await relockKit(join(root, at), kept))
    notes.push(
      `${path}: protected by the kit template; the formatters' change is undone (check may report its format)`,
    );
  return notes;
}

/**
 * `kit.lock` in `dir` with each file's hash read again from disk, after
 * `new-app` has formatted the copy; nothing without a `kit.lock`. The
 * files of `kept`, the template's protected core, first get their copied
 * text back: the formatters may not change the kit's version. Returns
 * the paths it put back.
 */
export async function relockKit(
  dir: string,
  kept: ReadonlyMap<string, string> = new Map(),
): Promise<string[]> {
  const path = join(dir, LOCK_FILE);
  const text = await readFile(path, 'utf8').catch(() => undefined);
  if (text === undefined) return [];
  const lock: unknown = JSON.parse(text);
  if (!isRecord(lock) || !isRecord(lock.files)) return [];
  const restored: string[] = [];
  for (const [name, own] of kept) {
    const file = join(dir, name);
    const now = await readFile(file, 'utf8').catch(() => undefined);
    if (now === undefined || now === own) continue;
    await writeFile(file, own);
    restored.push(name);
  }
  const files: Record<string, string> = {};
  for (const name of Object.keys(lock.files)) {
    // A file new-app did not write (`--into` leaves out the project's
    // package.json) leaves the lock.
    const text = await readFile(join(dir, name), 'utf8').catch(() => undefined);
    if (text !== undefined) files[name] = sha256(text);
  }
  const executable = (
    Array.isArray(lock.executable) ? (lock.executable as unknown[]) : []
  ).filter((name): name is string => typeof name === 'string' && name in files);
  for (const name of executable) {
    const file = join(dir, name);
    await chmod(file, (await stat(file)).mode | 0o111);
  }
  const { executable: _listed, ...rest } = lock;
  await writeFile(
    path,
    `${JSON.stringify({ ...rest, files, ...(executable.length === 0 ? {} : { executable }) }, undefined, 2)}\n`,
  );
  return restored;
}

/**
 * The shape's files of the closed set: each toolchain's configs, the member
 * configs of the crates the template holds, and the build script.
 */
function closedSet(
  shape: ShapeName,
  shaped: ReadonlyMap<string, string>,
  template: ReadonlyMap<string, string>,
): Map<string, string> {
  const toolchains = shapeDefinition(shape)
    .toolchains.map((id) => toolchainById(id))
    .filter((toolchain): toolchain is Toolchain => toolchain !== undefined);
  const paths = [
    ...toolchains.flatMap((toolchain) => toolchain.configs),
    ...toolchains.flatMap((toolchain) =>
      (toolchain.memberConfigs ?? []).filter((config) =>
        toolchain.markers.some((marker) =>
          template.has(posix.join(posix.dirname(config), marker)),
        ),
      ),
    ),
    BUILD_SCRIPT,
  ];
  return new Map(
    paths.flatMap((path) => {
      const text = shaped.get(path);
      return text === undefined ? [] : [[path, text] as const];
    }),
  );
}

/** Whether the template's config passes the shape's comparison. */
function passes(
  shape: ShapeName,
  path: string,
  shaped: string,
  own: string,
): boolean {
  const name = posix.basename(path);
  const lists = shapeDefinition(shape)
    .toolchains.map((id) => toolchainById(id))
    .find(
      (toolchain) =>
        toolchain?.configs.includes(path) === true ||
        toolchain?.memberConfigs?.includes(path) === true,
    );
  return (
    configDrift(path, shaped, own, {
      narrowable: lists?.narrowable?.[path] ?? lists?.narrowable?.[name],
      extendable: lists?.extendable?.[path] ?? lists?.extendable?.[name],
    }).length === 0
  );
}

/** A copy of a kit template: its files, the notes on what the shape replaced, and its protected core as copied. */
export interface KitCopy {
  readonly files: Map<string, string>;
  readonly notes: string[];
  /** The files of the template's `PROTECTED` core, by path, as copied. */
  readonly kept: ReadonlyMap<string, string>;
}

/** What new-app wrote of a copy: every file by repo path, and the template's protected core by project path. */
export interface WrittenCopy {
  readonly files: ReadonlyMap<string, string>;
  readonly kept: ReadonlyMap<string, string>;
}

/** A kit template's files by template-relative path, and which of them are executable. */
export interface KitTemplate {
  readonly files: ReadonlyMap<string, string>;
  readonly executable: readonly string[];
}

/** Where a shape's kit template comes from: `shapes/<shape>/kit.json`. */
export interface KitPin {
  /** The GitHub repository, `owner/name`. */
  readonly repository: string;
  /** The template's directory in it. */
  readonly path: string;
  /** The template's own app name, which the copy replaces. */
  readonly name: string;
  /** The kit's release; `unreleased` until the kit tags one. */
  readonly version: string;
  /** The full commit the template is copied at. */
  readonly commit: string;
}

/** What a `package.json` holds that `new-app --into` does not carry over: its scripts and dependencies, by name. */
export function manifestHoldings(text: string | undefined): string | undefined {
  const manifest: unknown = text === undefined ? undefined : JSON.parse(text);
  if (!isRecord(manifest)) return undefined;
  const held = ['scripts', 'dependencies', 'devDependencies'].flatMap(
    (field) => {
      const value = manifest[field];
      return isRecord(value) && Object.keys(value).length > 0
        ? [`${field} ${Object.keys(value).join(', ')}`]
        : [];
    },
  );
  return held.length === 0 ? undefined : held.join('; ');
}
