/**
 * The `host-seam` rule (ADR 0014, core rule 1 of
 * docs/guides/wasm-app-architecture.md): app and kit code reach the host
 * only through `wasi:*` interfaces and the kit traits, and everything
 * host-specific lives in the component's `src/host.rs`. Shipped once here
 * instead of as a test in every app.
 *
 * - **Bindings.** No Rust file but a component's `src/host.rs` (a crate
 *   with `wit/world.wit` beside its `src/`) names `wasmcloud::`, a
 *   `wasmcloud:` interface, `wit_bindgen` or `generate!` with any bracket.
 *   Comments do not count; string literals do, and whitespace is ignored,
 *   so `generate ! (` counts too. Tests and test data are exempt (a
 *   `tests/`, `fixtures/` or `testdata/` directory, `*_test.rs`,
 *   `tests.rs`).
 * - **World.** Every `import`, `include` and foreign `use` of a
 *   `wit/world.wit` names a `wasi:` package or one of `HOST_INTERFACES`,
 *   the platform's host interfaces. A named import (`import x: func()`) is
 *   refused: the host would have to supply it.
 *
 * A lexical rule cannot see what a macro expands to or what an exported
 * interface uses; the backstop is the committed import snapshot of the
 * built component (the artifact gate, ADR 0013). The rule fails at every
 * `check.lint` level: it is a boundary.
 */
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { lineAt, rustViews, testPath } from './rust-source.ts';
import { repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'host-seam';
/** The host interfaces the platform offers beside WASI: a world may import them, only `src/host.rs` binds them. */
const HOST_INTERFACES: readonly string[] = [
  'wasmcloud:nats/',
  'wasmcloud:postgres/',
];
const HOST_MODULE = 'src/host.rs';
const WORLD = 'wit/world.wit';

/** The markers of host bindings, matched in code without comments and whitespace; the first that matches is named. */
const MARKERS: readonly (readonly [RegExp, string])[] = [
  [/wasmcloud::/u, 'wasmcloud::'],
  [/wasmcloud:/u, 'a wasmcloud: interface'],
  [/wit_bindgen/u, 'wit_bindgen'],
  [/generate![([{]/u, 'generate!'],
];

export async function checkHostSeam(
  root: string,
  files?: readonly string[],
): Promise<RuleResult> {
  const listed = files ?? (await repoFiles(root));
  const worlds = listed.filter(
    (file) => (file === WORLD || file.endsWith(`/${WORLD}`)) && !testPath(file),
  );
  const components = new Set(
    worlds.map((world) => posix.dirname(posix.dirname(world))),
  );
  const sources = listed.filter(
    (file) =>
      file.endsWith('.rs') && !testPath(file) && !hostModule(file, components),
  );
  const findings = (
    await Promise.all([
      ...sources.map(async (file) =>
        bindingFindings(file, await readFile(join(root, file), 'utf8')),
      ),
      ...worlds.map(async (file) =>
        worldFindings(file, await readFile(join(root, file), 'utf8')),
      ),
    ])
  ).flat();
  return { rule: RULE, findings, notices: [] };
}

/** The component's own `src/host.rs`. */
function hostModule(file: string, components: ReadonlySet<string>): boolean {
  if (file !== HOST_MODULE && !file.endsWith(`/${HOST_MODULE}`)) return false;
  const dir =
    file === HOST_MODULE ? '.' : file.slice(0, -HOST_MODULE.length - 1);
  return components.has(dir);
}

/** One finding per line of a Rust file that names a host binding. */
export function bindingFindings(file: string, text: string): Finding[] {
  const { code } = rustViews(text);
  const findings: Finding[] = [];
  const dense = denseIndex(code);
  const seen = new Set<number>();
  for (const [pattern, name] of MARKERS) {
    const global = new RegExp(pattern.source, 'gu');
    for (const match of dense.text.matchAll(global)) {
      const line = lineAt(code, dense.positions[match.index] ?? 0);
      if (seen.has(line)) continue;
      seen.add(line);
      findings.push({
        file,
        line,
        message: `names ${name} outside the component's src/host.rs: app and kit code reach the host only through wasi:* and the kit traits (ADR 0014); move the binding into src/host.rs`,
      });
    }
  }
  return findings.toSorted((a, b) => (a.line ?? 0) - (b.line ?? 0));
}

/** The text without whitespace, with the index in the original of each character kept. */
function denseIndex(code: string): { text: string; positions: number[] } {
  const chars: string[] = [];
  const positions: number[] = [];
  for (let at = 0; at < code.length; at += 1) {
    const char = code[at] ?? '';
    if (/\s/u.test(char)) continue;
    chars.push(char);
    positions.push(at);
  }
  return { text: chars.join(''), positions };
}

const STATEMENT = /(^|[;{}])(\s*)(import|include|use)\s+([^;{}]+)/gu;

/** One finding per import, include or foreign use of a world that is neither WASI nor a listed host interface. */
export function worldFindings(file: string, text: string): Finding[] {
  const code = witCode(text);
  const findings: Finding[] = [];
  for (const match of code.matchAll(STATEMENT)) {
    const keyword = match[3] ?? '';
    const target = (match[4] ?? '').trim();
    if (keyword === 'use' && !target.includes(':')) continue;
    if (allowedImport(target)) continue;
    const at = match.index + (match[1] ?? '').length + (match[2] ?? '').length;
    findings.push({
      file,
      line: lineAt(code, at),
      message: `${keyword} ${target}: a world imports only wasi: packages and the platform's host interfaces (${HOST_INTERFACES.join(', ')}); anything else is a host the app could not move away from`,
    });
  }
  return findings;
}

export function allowedImport(target: string): boolean {
  return (
    target.startsWith('wasi:') ||
    HOST_INTERFACES.some((prefix) => target.startsWith(prefix))
  );
}

/** WIT text with its `//` and `/* … *\/` comments blanked, newlines kept. */
function witCode(text: string): string {
  return text.replaceAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\//gu, (comment) =>
    comment.replaceAll(/[^\n]/gu, ' '),
  );
}
