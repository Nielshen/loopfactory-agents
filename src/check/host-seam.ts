/**
 * The `host-seam` rule (ADR 0014, core rule 1 of
 * docs/guides/wasm-app-architecture.md): app and kit code reach the host
 * only through `wasi:*` interfaces and the kit traits, and everything
 * host-specific lives in the component's `src/host.rs`. Shipped once here
 * instead of as a test in every app.
 *
 * It holds for every wasm app and the crates Cargo builds into it
 * (`rust-apps.ts`): the app's own, the kit's and any other it reaches by
 * path, wherever they lie. A component without `app.toml`, such as a
 * platform's own, is no app.
 *
 * - **Bindings.** No production Rust file of those crates but the app's
 *   `src/host.rs` names `wasmcloud::`, a `wasmcloud:` interface,
 *   `wit_bindgen` or `generate!` with any bracket. Comments and test code
 *   do not count; string literals do, and so does whitespace around `::`
 *   and `!` (`generate ! (`).
 * - **World.** Every `import`, `include` and foreign `use` of an app's
 *   `wit/world.wit` names a `wasi:` package or one of `HOST_INTERFACES`,
 *   the platform's host interfaces. A named import (`import x: func()`) is
 *   refused: the host would have to supply it.
 *
 * A lexical rule cannot see what a macro expands to or what an exported
 * interface uses, nor a binding under another name (`wasmcloud_component::`,
 * `use wit_bindgen::generate as g`, `include!` of a file that is not
 * `.rs`); the backstop is the committed import snapshot of the built
 * component (the artifact gate, ADR 0013). The rule fails at every
 * `check.lint` level: it is a boundary.
 */
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type { ProjectConfig } from '../harness-config.ts';
import { rustApps } from './rust-apps.ts';
import { blank, cfgTestRanges, lineAt, rustViews } from './rust-source.ts';
import { repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'host-seam';
/** The host interfaces the platform offers beside WASI: a world may import them, only `src/host.rs` binds them. */
const HOST_INTERFACES: readonly string[] = [
  'wasmcloud:nats/',
  'wasmcloud:postgres/',
];
/** The one module of an app with host bindings. */
const HOST_MODULE = 'src/host.rs';
const WORLD = 'wit/world.wit';

/**
 * The markers of host bindings, matched in code without comments, with
 * any whitespace around `::` and `!`; the first that matches a line is
 * named. A `wasmcloud:` interface is a package path (`wasmcloud:nats`),
 * not a binding named `wasmcloud` with a type.
 */
const MARKERS: readonly (readonly [RegExp, string])[] = [
  [/\bwasmcloud\s*::/gu, 'wasmcloud::'],
  [/\bwasmcloud:[a-z]/gu, 'a wasmcloud: interface'],
  [/\bwit_bindgen\b/gu, 'wit_bindgen'],
  [/\bgenerate\s*!\s*[([{]/gu, 'generate!'],
];

export async function checkHostSeam(
  root: string,
  files?: readonly string[],
  projects?: readonly ProjectConfig[],
): Promise<RuleResult> {
  // Native Rust projects have no wasmCloud/WASI host boundary (ADR 0028).
  if (
    projects !== undefined &&
    projects.some((project) => project.path === '.') &&
    projects.every((project) => project.shape === 'rust-native')
  )
    return { rule: RULE, findings: [], notices: [] };
  const listed = files ?? (await repoFiles(root));
  const present = new Set(listed);
  const apps = (await rustApps(root, listed)).filter(
    (app) => projectShapeAt(app.dir, projects) !== 'rust-native',
  );
  const hosts = new Set(apps.map((app) => posix.join(app.dir, HOST_MODULE)));
  const worlds = apps
    .map((app) => posix.join(app.dir, WORLD))
    .filter((world) => present.has(world));
  const sources = [...new Set(apps.flatMap((app) => app.sources))]
    .filter((file) => !hosts.has(file))
    .toSorted();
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

/** The shape of the deepest configured project that holds `dir`. */
function projectShapeAt(
  dir: string,
  projects: readonly ProjectConfig[] | undefined,
): string | undefined {
  if (projects === undefined) return undefined;
  const depth = (path: string): number => (path === '.' ? 0 : path.length);
  let owner: ProjectConfig | undefined;
  for (const project of projects) {
    const inside =
      project.path === '.' ||
      dir === project.path ||
      dir.startsWith(`${project.path}/`);
    if (
      inside &&
      (owner === undefined || depth(project.path) > depth(owner.path))
    )
      owner = project;
  }
  return owner?.shape;
}

/** One finding per line of a Rust file that names a host binding. */
export function bindingFindings(file: string, text: string): Finding[] {
  const views = rustViews(text);
  const code = blank(views.code, cfgTestRanges(views.masked));
  const findings: Finding[] = [];
  const seen = new Set<number>();
  for (const [pattern, name] of MARKERS)
    for (const match of code.matchAll(pattern)) {
      const line = lineAt(code, match.index);
      if (seen.has(line)) continue;
      seen.add(line);
      findings.push({
        file,
        line,
        message: `names ${name} outside the app's src/host.rs: app and kit code reach the host only through wasi:* and the kit traits (ADR 0014); move the binding into src/host.rs`,
      });
    }
  return findings.toSorted((a, b) => (a.line ?? 0) - (b.line ?? 0));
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
