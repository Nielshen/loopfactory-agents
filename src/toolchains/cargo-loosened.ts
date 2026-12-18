/**
 * Loosenings in a Rust project, for the `loosened` rule (ADR 0013,
 * docs/guides/rust.md). Clippy refuses an outer `#[allow]` and any
 * `allow` or `expect` without a reason, but not an inner
 * `#![allow(…, reason = …)]`, and it cannot see a lint lowered in
 * `Cargo.toml`. So:
 *
 * - every `allow` and `expect` attribute (outer, inner, inside `cfg_attr`)
 *   is listed with its reason, and `cargo-machete`'s ignored crates too;
 * - a lint the shape's `[workspace.lints]` sets but the project's lacks or
 *   sets lower, a lint the project sets to `allow` beyond the shape's, and
 *   Clippy's `all` or `correctness` below `deny` are findings;
 * - a package that does not take the workspace lints
 *   (`[lints] workspace = true`) is a finding.
 */
import { isRecord } from '../check/shared.ts';
import type { LooseningFinding, LooseningScan } from './toolchain.ts';

const MANIFEST = 'Cargo.toml';
const LEVELS = ['allow', 'warn', 'deny', 'forbid'] as const;
/** Clippy's groups that hold its deny-by-default lints. */
const DENY_GROUPS = new Set(['clippy.all', 'clippy.correctness']);
const ATTRIBUTE_START = /#(!?)\[/gu;
const LINT_CALL = /(?:^|[\s,(])(allow|expect)\s*\(/gu;

export const cargoLoosenings: LooseningScan = {
  files: ['**/*.rs', '**/Cargo.toml'],
  scan: (files, shape) => {
    const notices: string[] = [];
    const findings: LooseningFinding[] = [];
    for (const [path, text] of files) {
      if (path.endsWith('.rs')) notices.push(...attributeNotices(path, text));
      else if (path === MANIFEST || path.endsWith(`/${MANIFEST}`)) {
        const manifest = parseManifest(path, text, findings);
        if (manifest === undefined) continue;
        notices.push(...macheteIgnores(path, manifest));
        findings.push(...packageLints(path, manifest));
        const shaped = shape.get(MANIFEST);
        if (path === MANIFEST && shaped !== undefined)
          findings.push(...loweredLints(manifest, Bun.TOML.parse(shaped)));
      }
    }
    return { notices, findings };
  },
};

/** One notice per `allow` or `expect` attribute of a Rust file. */
export function attributeNotices(path: string, text: string): string[] {
  const notices: string[] = [];
  for (const match of text.matchAll(ATTRIBUTE_START)) {
    const start = match.index;
    const lineStart = text.lastIndexOf('\n', start) + 1;
    if (text.slice(lineStart, start).trimStart().startsWith('//')) continue;
    const body = balanced(text, start + match[0].length - 1, '[', ']');
    if (body === undefined) continue;
    const line = text.slice(0, start).split('\n').length;
    const inner = match[1] === '!';
    for (const call of body.matchAll(LINT_CALL)) {
      const open = call.index + call[0].length - 1;
      const args = balanced(body, open, '(', ')');
      if (args === undefined) continue;
      const parts = topLevel(args);
      const reason = parts
        .map((part) => /^reason\s*=\s*"((?:[^"\\]|\\.)*)"$/su.exec(part))
        .find((found) => found !== null)?.[1];
      const lints = parts.filter((part) => !/^reason\s*=/u.test(part));
      notices.push(
        `${path}:${line}: ${inner ? '#!' : '#'}[${call[1] ?? ''}(${lints.join(', ')})]: ${reason ?? 'no reason'}`,
      );
    }
  }
  return notices;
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

function parseManifest(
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
      message: `does not parse: ${error instanceof Error ? error.message : String(error)}`,
    });
    return undefined;
  }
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

/** The lints of the shape's `[workspace.lints]` that the project lacks or lowers. */
function loweredLints(
  manifest: Record<string, unknown>,
  shaped: unknown,
): LooseningFinding[] {
  const want = lintLevels(dig(shaped, ['workspace', 'lints']));
  const have = lintLevels(dig(manifest, ['workspace', 'lints']));
  const findings: LooseningFinding[] = [];
  const lowered = (message: string): void => {
    findings.push({ file: MANIFEST, message });
  };
  for (const [lint, level] of want) {
    const given = have.get(lint);
    if (given === undefined)
      lowered(`[workspace.lints] lacks ${lint} = "${level}" of the shape`);
    else if (rank(given) < rank(level))
      lowered(
        `[workspace.lints] lowers ${lint} to "${given}"; the shape sets "${level}"`,
      );
  }
  for (const [lint, level] of have) {
    if (want.has(lint)) continue;
    if (level === 'allow')
      lowered(
        `[workspace.lints] allows ${lint}; loosen in the code with #[expect(…, reason = "…")]`,
      );
    else if (DENY_GROUPS.has(lint) && rank(level) < rank('deny'))
      lowered(
        `[workspace.lints] sets ${lint} to "${level}", which lowers Clippy's deny-by-default lints`,
      );
  }
  return findings;
}

/** `tool.lint` to level, from a `[lints]` table; `{ level, priority }` counts its level. */
function lintLevels(
  table: Record<string, unknown> | undefined,
): Map<string, string> {
  const levels = new Map<string, string>();
  for (const [tool, lints] of Object.entries(table ?? {})) {
    if (!isRecord(lints)) continue;
    for (const [lint, value] of Object.entries(lints)) {
      const level = isRecord(value) ? value.level : value;
      if (typeof level === 'string') levels.set(`${tool}.${lint}`, level);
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
