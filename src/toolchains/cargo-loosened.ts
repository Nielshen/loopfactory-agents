/**
 * Loosenings in a Rust project, for the `loosened` rule (ADR 0013,
 * docs/guides/rust.md). The compiler is the guard for lint attributes:
 * clippy runs with `-F` for every deny-by-default lint and every lint the
 * shape denies (`FORBIDDEN_LINTS`), so rustc refuses any attribute that
 * lowers one, however it is spelled or built; the `wasm32` step denies the
 * Clippy ones instead (`cargo.ts`). This scan lists the rest and
 * guards what the compiler cannot see:
 *
 * - every `allow`, `expect` and `warn` attribute (outer, inner, inside
 *   `cfg_attr`, `r#` names) is listed with its reason and, when it names a
 *   denied lint or a whole group, what it weakens; an attribute a macro
 *   builds is listed as unread; so are `cargo-machete`'s ignored crates;
 * - findings: such an attribute of a Clippy lint clippy forbids, or of a
 *   group that holds one (`forbiddenClippy`): the `wasm32` step only denies
 *   Clippy's lints, so code only `wasm32` compiles could lower one;
 * - findings: in `[workspace.lints]` a lint of the shape dropped, lowered or
 *   moved to another priority; any lint or group set to `allow`; a lint or
 *   group that holds a deny-by-default lint below `deny`; a group below
 *   `deny` at a priority that can override the shape's single lints (0 or
 *   more); a package that does not take the workspace lints;
 * - findings: the cargo configuration is a closed set the shape owns, not a
 *   list of spellings to recognise: in any `.cargo/config.toml` cargo reads
 *   (the project's, every directory above it, `CARGO_HOME`) a key outside
 *   `source.*` and the keys the shape's copy sets (outside the repo also
 *   `OUTSIDE_KEYS`) is a finding (flags, an argfile, `[env]`, `[alias]`, a
 *   rustc or its wrapper, a runner), and so is any environment variable of
 *   `CONFIG_ENV` that is set; `sccache` as the rustc wrapper aside;
 * - findings: a build script the shape does not have, and a package the
 *   root workspace does not hold (`cargo-workspace.ts`).
 *
 * Every finding fails at both lint levels: a lowered deny-by-default lint
 * would pass a `warn` repo, and any other lowered lint an agent's `error` run.
 */
import { dirname, isAbsolute, join } from 'node:path';
import { isRecord } from '../check/shared.ts';
import {
  DENY_BY_DEFAULT,
  FORBIDDEN_CLIPPY,
  GROUPS_WITH_DENY,
  LINT_GROUPS,
} from './cargo-lints.ts';
import { workspaceFindings } from './cargo-workspace.ts';
import type { LooseningFinding, LooseningScan } from './toolchain.ts';

const MANIFEST = 'Cargo.toml';
/** Where the shape's files a project may hold as they are sit in `shape`. */
const ALLOWED = 'allowed/';
/** The build script the shape renders: the one a project may hold. */
const BUILD_SCRIPT = 'build.rs';
const CARGO_CONFIG = /(?:^|\/)\.cargo\/config(?:\.toml)?$/u;
const LEVELS = ['allow', 'warn', 'deny', 'forbid'] as const;
const ATTRIBUTE_START = /#\s*(!?)\s*\[/gu;
const LINT_CALL = /(?:^|[\s,(])(?:r#)?(allow|expect|warn)\s*\(/gu;
const CARGO_CONFIG_FILE = '.cargo/config.toml';
/** A cargo config may always say where crates come from. */
const OPEN_TABLE = 'source';
/**
 * The environment that changes how cargo builds or what Clippy checks,
 * beside the config files: flags, argfiles, another rustc or rustdoc, a
 * wrapper, an alias that renames a step's subcommand, a test runner,
 * another clippy.toml, Clippy's own arguments. Set to anything, it is a
 * finding.
 */
const CONFIG_ENV =
  /^(?:RUSTFLAGS|RUSTDOCFLAGS|RUSTC|RUSTDOC|RUSTC_WRAPPER|RUSTC_WORKSPACE_WRAPPER|RUSTUP_TOOLCHAIN|CARGO_ENCODED_\w+|CARGO_BUILD_RUST\w*|CARGO_BUILD_TARGET|CARGO_ALIAS_\w+|CARGO_PROFILE_\w+|CARGO_UNSTABLE_\w+|CLIPPY_CONF_DIR|CLIPPY_ARGS|CARGO_TARGET_\w+_(?:RUSTFLAGS|RUSTDOCFLAGS|RUNNER))$/u;
/**
 * What a cargo config outside the repo (`~/.cargo`, `CARGO_HOME`, a
 * directory above the repo) may set beside `source.*`: key families that
 * reach the network, the terminal, new crates, installs, parallelism, the
 * target directory and debug info, none of which changes what a lint
 * reports (docs/guides/rust.md). The repo's own config stays closed.
 */
const OUTSIDE_KEYS: readonly RegExp[] = [
  /^net\./u,
  /^http\./u,
  /^registries\./u,
  /^registry\./u,
  /^term\./u,
  /^cargo-new\./u,
  /^install\./u,
  /^credential-provider$/u,
  /^build\.jobs$/u,
  /^build\.target-dir$/u,
  /^profile\.[^.]+\.(?:debug|incremental)$/u,
];
/** Wrappers that pass rustc's arguments through unchanged, by file name. */
const PASS_THROUGH_WRAPPERS = new Set(['sccache']);
const WRAPPER_ENV = new Set(['RUSTC_WRAPPER', 'RUSTC_WORKSPACE_WRAPPER']);
const WRAPPER_KEYS = new Set([
  'build.rustc-wrapper',
  'build.rustc-workspace-wrapper',
]);
/** An attribute whose name is a macro variable: `#[$level(…)]`, `#[$meta]`, `cfg_attr(x, $meta)`. */
const MACRO_ATTRIBUTE = /(?:^|[(,])\s*\$[A-Za-z_]\w*\s*(?:[(),]|$)/u;

export const cargoLoosenings: LooseningScan = {
  files: ['**/*.rs', '**/Cargo.toml', '.cargo/config.toml', '.cargo/config'],
  outside: (dir, env) => cargoConfigFiles(dir, env, true),
  scan: (files, shape, env) => {
    const shaped = shape.get(MANIFEST);
    const shapeLints = lintLevels(
      dig(shaped === undefined ? {} : Bun.TOML.parse(shaped), [
        'workspace',
        'lints',
      ]),
    );
    const configKeys = new Set(
      tableLeaves(parseQuiet(shape.get(CARGO_CONFIG_FILE) ?? '') ?? {}, '').map(
        ([key]) => key,
      ),
    );
    const notices: string[] = [];
    const findings: LooseningFinding[] = [];
    const manifests = new Map<string, Record<string, unknown>>();
    for (const [path, text] of files) {
      if (path.endsWith('.rs')) {
        notices.push(...attributes(path, text, shapeLints));
        findings.push(...forbiddenClippy(path, text));
      } else if (CARGO_CONFIG.test(path) || isAbsolute(path))
        findings.push(...configKeysOutside(path, text, configKeys));
      else if (path === MANIFEST || path.endsWith(`/${MANIFEST}`)) {
        const manifest = parseToml(path, text, findings);
        if (manifest === undefined) continue;
        manifests.set(path, manifest);
        notices.push(...macheteIgnores(path, manifest));
        findings.push(...packageLints(path, manifest));
        if (path === MANIFEST)
          findings.push(...loweredLints(manifest, shapeLints));
      }
    }
    findings.push(
      ...workspaceFindings(
        manifests,
        files,
        [...shape]
          .filter(([path]) => path.startsWith(ALLOWED) || path === BUILD_SCRIPT)
          .map(([, text]) => text),
      ),
      ...configEnv(env),
    );
    return { notices, findings };
  },
};

/**
 * The cargo config files that apply to a build in `dir`: `.cargo/config.toml`
 * (and the old `.cargo/config`) in `dir` itself when `own`, in every
 * directory above it, and in `CARGO_HOME`.
 */
export function cargoConfigFiles(
  dir: string,
  env: Readonly<Record<string, string | undefined>>,
  own: boolean,
): string[] {
  const dirs = own ? [dir, ...ancestors(dir)] : ancestors(dir);
  const home =
    env.CARGO_HOME ??
    (env.HOME === undefined ? undefined : join(env.HOME, '.cargo'));
  return [
    ...dirs.flatMap((at) => [
      join(at, '.cargo', 'config.toml'),
      join(at, '.cargo', 'config'),
    ]),
    ...(home === undefined
      ? []
      : [join(home, 'config.toml'), join(home, 'config')]),
  ];
}

/** Every directory above `dir`, nearest first. */
export function ancestors(dir: string): string[] {
  const dirs: string[] = [];
  for (let current = dir; dirname(current) !== current;) {
    current = dirname(current);
    dirs.push(current);
  }
  return dirs;
}

/** The `allow`, `expect` and `warn` attributes of a Rust file, listed with what they weaken. */
export function attributes(
  path: string,
  text: string,
  shapeLints: ReadonlyMap<string, Level> = new Map(),
): string[] {
  const { calls, built } = lintCalls(text);
  return [
    ...built.map(
      (found) =>
        `${path}:${found}: built by a macro, its lint level is not read here`,
    ),
    ...calls.map(({ line, inner, kind, lints, reason }) => {
      const weakened = lints.flatMap((lint) => {
        const why = weakens(cargoName(lint), shapeLints);
        return why === undefined ? [] : [why];
      });
      return `${path}:${line}: ${inner ? '#!' : '#'}[${kind}(${lints.join(', ')})]: ${reason ?? 'no reason'}${weakened.length === 0 ? '' : ` (${weakened.join('; ')})`}`;
    }),
  ].sort((a, b) => lineOf(a) - lineOf(b));
}

function lineOf(notice: string): number {
  return Number(/:(\d+): /u.exec(notice)?.[1] ?? 0);
}

/**
 * An `allow`, `expect` or `warn` the source writes of a Clippy lint clippy
 * forbids, or of a group that holds one: findings. The host step refuses
 * them (E0453), but the `wasm32` step only denies Clippy's lints, so one
 * that only `wasm32` compiles (`cfg_attr(target_arch = "wasm32", …)`, a
 * `#[cfg]` item) would pass there. What a macro builds is not read here:
 * wit-bindgen's `#[allow(clippy::all)]` is why the step denies.
 */
export function forbiddenClippy(
  path: string,
  text: string,
): LooseningFinding[] {
  return lintCalls(text).calls.flatMap(({ line, kind, lints }) =>
    lints
      .map((lint) => cargoName(lint))
      .filter((name) => FORBIDDEN_CLIPPY.has(name))
      .map((name) => ({
        file: path,
        line,
        message: `${kind}(${name.replace('.', '::')}): the shape does not let the source lower it${LINT_GROUPS.has(name) ? ' (a group that holds a forbidden lint)' : ''}; fix the code instead`,
      })),
  );
}

/** The lint calls of a Rust file's attributes, and the lines of those a macro builds. */
function lintCalls(text: string): { calls: LintCall[]; built: string[] } {
  const calls: LintCall[] = [];
  const built: string[] = [];
  const { code, quoted } = withoutComments(text);
  for (const match of code.matchAll(ATTRIBUTE_START)) {
    const start = match.index;
    if (quoted[start] === true) continue;
    const body = balanced(code, start + match[0].length - 1, '[', ']');
    if (body === undefined) continue;
    const line = code.slice(0, start).split('\n').length;
    if (MACRO_ATTRIBUTE.test(body)) built.push(`${line}: #[${body.trim()}]`);
    for (const call of body.matchAll(LINT_CALL)) {
      const args = balanced(body, call.index + call[0].length - 1, '(', ')');
      if (args === undefined) continue;
      const parts = topLevel(args);
      calls.push({
        line,
        inner: match[1] === '!',
        kind: call[1] ?? '',
        lints: parts.filter((part) => !/^reason\s*=/u.test(part)),
        reason: parts
          .map((part) => /^reason\s*=\s*"((?:[^"\\]|\\.)*)"$/su.exec(part))
          .find((found) => found !== null)?.[1],
      });
    }
  }
  return { calls, built };
}

/** One `allow`, `expect` or `warn` call in an attribute of a Rust file. */
interface LintCall {
  readonly line: number;
  readonly inner: boolean;
  readonly kind: string;
  readonly lints: readonly string[];
  readonly reason: string | undefined;
}

/**
 * The text with its comments blanked (newlines kept, so lines still count),
 * and which positions lie inside a string or char literal.
 */
function withoutComments(text: string): { code: string; quoted: boolean[] } {
  const out = Array.from({ length: text.length }, (_, index) =>
    text.charAt(index),
  );
  const quoted: boolean[] = Array.from({ length: text.length }, () => false);
  const blank = (from: number, to: number): void => {
    for (let index = from; index < to; index += 1)
      if (out[index] !== '\n') out[index] = ' ';
  };
  let index = 0;
  while (index < text.length) {
    const rest = text.slice(index, index + 4);
    if (rest.startsWith('//')) {
      const end = text.indexOf('\n', index);
      const stop = end === -1 ? text.length : end;
      blank(index, stop);
      index = stop;
    } else if (rest.startsWith('/*')) {
      let depth = 0;
      let at = index;
      do {
        if (text.startsWith('/*', at)) {
          depth += 1;
          at += 2;
        } else if (text.startsWith('*/', at)) {
          depth -= 1;
          at += 2;
        } else at += 1;
      } while (depth > 0 && at < text.length);
      blank(index, at);
      index = at;
    } else if (/^'(?:\\.|[^\\'])'/u.test(rest)) {
      const size = rest[1] === '\\' ? 4 : 3;
      for (let at = index; at < index + size; at += 1) quoted[at] = true;
      index += size;
    } else if (rest.startsWith('"') || /^b?r#*"/u.test(rest)) {
      const raw = /^b?r(#*)"/u.exec(text.slice(index));
      const close = raw === null ? '"' : `"${raw[1] ?? ''}`;
      let at = index + (raw === null ? 1 : raw[0].length);
      while (at < text.length && !text.startsWith(close, at))
        at += raw === null && text[at] === '\\' ? 2 : 1;
      const end = Math.min(text.length, at + close.length);
      for (let mark = index; mark < end; mark += 1) quoted[mark] = true;
      index = end;
    } else index += 1;
  }
  return { code: out.join(''), quoted };
}

/** The text between the bracket at `open` and its match; undefined when unbalanced. */
function balanced(
  text: string,
  open: number,
  left: string,
  right: string,
): string | undefined {
  let depth = 0;
  let quoted = false;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '\\') index += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === left) depth += 1;
    else if (char === right) {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, index);
    }
  }
  return undefined;
}

/** The comma-separated parts of an argument list, outside nested brackets and strings. */
function topLevel(args: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let current = '';
  for (let index = 0; index < args.length; index += 1) {
    const char = args[index] ?? '';
    if (quoted) {
      if (char === '\\') {
        current += char + (args[index + 1] ?? '');
        index += 1;
        continue;
      }
      if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if ('([{'.includes(char)) depth += 1;
    else if (')]}'.includes(char)) depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim() !== '') parts.push(current.trim());
  return parts;
}

/**
 * The keys of a cargo config file outside the closed set: `source.*` and
 * the keys the shape's copy sets, and for a file outside the repo (an
 * absolute path) also `OUTSIDE_KEYS`. Reported by key, never by value.
 */
function configKeysOutside(
  path: string,
  text: string,
  allowed: ReadonlySet<string>,
): LooseningFinding[] {
  const findings: LooseningFinding[] = [];
  const config = parseToml(path, text, findings);
  if (config === undefined) return findings;
  const user = isAbsolute(path);
  const outside = tableLeaves(config, '')
    .filter(
      ([key, value]) =>
        !allowed.has(key) &&
        !key.startsWith(`${OPEN_TABLE}.`) &&
        !(
          user &&
          (OUTSIDE_KEYS.some((family) => family.test(key)) ||
            (WRAPPER_KEYS.has(key) && passThrough(value)))
        ),
    )
    .map(([key]) => key);
  if (outside.length > 0)
    findings.push({
      file: path,
      message: user
        ? `sets ${outside.join(', ')}: a cargo config outside the repo may only set source.* and keys that cannot change a lint (net, http, registries, registry, term, cargo-new, install, credential-provider, build.jobs, build.target-dir, profile.*.debug and .incremental), as flags, [env], [alias], another rustc, a wrapper or a runner can change what the steps check`
        : `sets ${outside.join(', ')}: a cargo config may only say where crates come from (source.*) and what the shape's ${CARGO_CONFIG_FILE} sets, as flags, [env], [alias], another rustc, a wrapper or a runner can change what the steps check`,
    });
  return findings;
}

/** The dotted paths of a table's leaves with their values; an array is a leaf. */
function tableLeaves(
  table: Record<string, unknown>,
  at: string,
): [string, unknown][] {
  return Object.entries(table).flatMap(([key, value]) => {
    const path = at === '' ? key : `${at}.${key}`;
    return isRecord(value)
      ? tableLeaves(value, path)
      : [[path, value] as [string, unknown]];
  });
}

/** The TOML table of `text`; undefined when it does not parse. */
function parseQuiet(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = Bun.TOML.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A file's TOML table, or a finding when it does not parse. The parser's
 * message is left out for a file outside the repo: it can quote a value,
 * such as a token in `~/.cargo/config.toml`.
 */
function parseToml(
  path: string,
  text: string,
  findings: LooseningFinding[],
): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = Bun.TOML.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch (error) {
    findings.push({
      file: path,
      message: isAbsolute(path)
        ? 'is not valid TOML'
        : `is not valid TOML: ${error instanceof Error ? error.message : String(error)}`,
    });
    return undefined;
  }
}

/**
 * The variables of `CONFIG_ENV` that are set, by name only; a rustc
 * wrapper that passes the arguments through (`sccache`) is no loosening.
 */
function configEnv(
  env: Readonly<Record<string, string | undefined>>,
): LooseningFinding[] {
  return Object.entries(env)
    .filter(([name, value = '']) => CONFIG_ENV.test(name) && value !== '')
    .filter(
      ([name, value = '']) => !(WRAPPER_ENV.has(name) && passThrough(value)),
    )
    .map(([name]) => name)
    .toSorted()
    .map((name) => ({
      file: `$${name}`,
      message: `${name} is set: it changes how cargo builds or what Clippy checks behind the shape's config; unset it`,
    }));
}

/**
 * A rustc wrapper that passes the arguments through unchanged: `sccache`
 * by its bare name, found on `PATH`. A path, relative or absolute, may name
 * any script that only bears the name.
 */
function passThrough(value: unknown): boolean {
  return typeof value === 'string' && PASS_THROUGH_WRAPPERS.has(value);
}

/**
 * Why `name` at a level below `deny` weakens the bar; undefined when it
 * may only raise a lint (an allow-by-default lint at `warn`).
 */
function weakens(
  name: string,
  shapeLints: ReadonlyMap<string, Level>,
): string | undefined {
  const shaped = shapeLints.get(name);
  if (shaped !== undefined && rank(shaped.level) >= rank('deny'))
    return `the shape denies ${name}`;
  if (DENY_BY_DEFAULT.has(name)) return `${name} is denied by default`;
  if (GROUPS_WITH_DENY.has(name))
    return `${name} holds lints denied by default`;
  if (LINT_GROUPS.has(name)) return `${name} is a whole group`;
  return undefined;
}

/** A lint path as `Cargo.toml` spells it: `clippy::eq-op` is `clippy.eq_op`, `dead_code` is `rust.dead_code`. */
function cargoName(path: string): string {
  const parts = path
    .replaceAll(/\s+/gu, '')
    .split('::')
    .map((part) => part.replace(/^r#/u, ''));
  const [tool, lint] =
    parts.length === 1
      ? ['rust', parts[0] ?? '']
      : [parts[0] ?? '', parts.slice(1).join('::')];
  return `${tool}.${lint.replaceAll('-', '_')}`;
}

/** The crates `[package.metadata.cargo-machete] ignored` keeps from the unused gate. */
function macheteIgnores(
  path: string,
  manifest: Record<string, unknown>,
): string[] {
  const ignored = dig(manifest, [
    'package',
    'metadata',
    'cargo-machete',
  ])?.ignored;
  return Array.isArray(ignored)
    ? ignored.map(
        (name) =>
          `${path}: cargo-machete ignores ${String(name)} (unused dependency gate)`,
      )
    : [];
}

/** A package of a workspace with lints must take them. */
function packageLints(
  path: string,
  manifest: Record<string, unknown>,
): LooseningFinding[] {
  if (!isRecord(manifest.package)) return [];
  const lints = manifest.lints;
  if (isRecord(lints) && lints.workspace === true) return [];
  return [
    {
      file: path,
      message:
        'the package does not take the workspace lints: write `[lints]` with `workspace = true`',
    },
  ];
}

/** What the project's `[workspace.lints]` lowers against the shape's (none without a shape) and the defaults. */
function loweredLints(
  manifest: Record<string, unknown>,
  want: ReadonlyMap<string, Level>,
): LooseningFinding[] {
  const have = lintLevels(dig(manifest, ['workspace', 'lints']));
  const findings: LooseningFinding[] = [];
  const lowered = (message: string): void => {
    findings.push({ file: MANIFEST, message: `[workspace.lints] ${message}` });
  };
  for (const [lint, shaped] of want) {
    const given = have.get(lint);
    if (given === undefined) {
      if (shaped.level !== 'allow')
        lowered(`lacks ${lint} = "${shaped.level}" of the shape`);
    } else if (rank(given.level) < rank(shaped.level))
      lowered(
        `lowers ${lint} to "${given.level}"; the shape sets "${shaped.level}"`,
      );
    else if (given.priority !== shaped.priority)
      lowered(
        `moves ${lint} to priority ${given.priority}; the shape sets ${shaped.priority}`,
      );
  }
  for (const [lint, { level, priority }] of have) {
    if (want.has(lint) || rank(level) >= rank('deny')) continue;
    if (level === 'allow') {
      lowered(
        `allows ${lint}; loosen in the code with #[expect(…, reason = "…")]`,
      );
      continue;
    }
    if (DENY_BY_DEFAULT.has(lint) || GROUPS_WITH_DENY.has(lint))
      lowered(
        `sets ${lint} to "${level}", which lowers lints denied by default`,
      );
    else if (LINT_GROUPS.has(lint) && priority >= 0)
      lowered(
        `sets the group ${lint} to "${level}" at priority ${priority}, which can override the shape's single lints; give it a negative priority`,
      );
  }
  return findings;
}

/** `tool.lint` to level and priority, from a `[lints]` table. */
function lintLevels(
  table: Record<string, unknown> | undefined,
): Map<string, Level> {
  const levels = new Map<string, Level>();
  for (const [tool, lints] of Object.entries(table ?? {})) {
    if (!isRecord(lints)) continue;
    for (const [lint, value] of Object.entries(lints)) {
      const level = isRecord(value) ? value.level : value;
      const priority = isRecord(value) ? value.priority : 0;
      if (typeof level === 'string')
        levels.set(`${tool}.${lint.replaceAll('-', '_')}`, {
          level,
          priority: typeof priority === 'number' ? priority : 0,
        });
    }
  }
  return levels;
}

function rank(level: string): number {
  return (LEVELS as readonly string[]).indexOf(level);
}

function dig(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> | undefined {
  let current: unknown = value;
  for (const key of keys)
    current = isRecord(current) ? current[key] : undefined;
  return isRecord(current) ? current : undefined;
}

interface Level {
  readonly level: string;
  readonly priority: number;
}
