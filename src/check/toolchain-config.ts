/**
 * The `toolchain-config` rule (ADR 0013; docs/plan/build/step-22-toolchains.md):
 * a language's config files that cannot extend a shared base are copies of
 * what the project's shape renders, so a product cannot quietly loosen
 * them. For each shaped project of `harness.config.ts` and each file its
 * toolchain module lists in `configs`:
 *
 * - the file must exist;
 * - a TOML file must set every key the shape sets to the shape's value, and
 *   no key the shape does not set. Two exceptions: a key under a
 *   `# product:` comment in the shape is the product's own list, any value
 *   goes; a list the module names in `narrowable` may lose entries, which
 *   is stricter (fewer allowed licences, registries);
 * - any other file must equal the shape's text;
 * - no file of the module's `strays` may exist beside them (a `.clippy.toml`
 *   that clippy reads instead of `clippy.toml`, a nested `rustfmt.toml`):
 *   the configuration is a closed set the shape owns;
 * - every artifact of the project lies under the module's `artifactRoot`.
 */
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { configSection } from '../harness-config.ts';
import { SHAPES_DIR } from '../harness-facts.ts';
import { shapeDefinition, shapedProjects } from '../shape.ts';
import type { ShapeName, ShapedProject } from '../shape.ts';
import { render } from '../stubs.ts';
import { toolchainById } from '../toolchains/index.ts';
import type { Toolchain } from '../toolchains/toolchain.ts';
import { isRecord, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'toolchain-config';
/** A comment that marks the next key as a list the product fills itself. */
const PRODUCT_MARK = /^\s*#\s*product:/u;
const TABLE = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/u;
const KEY = /^\s*(#\s*)?("[^"]+"|[A-Za-z0-9_-]+)\s*=/u;

export async function checkToolchainConfig(root: string): Promise<RuleResult> {
  const projects = shapedProjects({
    projects: await configSection(root, 'projects'),
  });
  const findings: Finding[] = [];
  const files = projects.length === 0 ? [] : await repoFiles(root);
  for (const project of projects) {
    const toolchain = toolchainById(shapeDefinition(project.shape).toolchain);
    if (toolchain === undefined) continue;
    findings.push(
      ...strayConfigs(project.path, toolchain, files),
      ...strayArtifacts(project, toolchain),
    );
    for (const config of toolchain.configs) {
      const shaped = await shapeFile(project.shape, config, project.name);
      if (shaped === undefined) continue;
      const file = project.path === '.' ? config : `${project.path}/${config}`;
      const own = await readFile(join(root, file), 'utf8').catch(
        () => undefined,
      );
      if (own === undefined) {
        findings.push({
          file,
          message: `missing: the shape ${project.shape} writes it`,
        });
        continue;
      }
      findings.push(
        ...configDrift(file, shaped, own, toolchain.narrowable?.[config] ?? []),
      );
    }
  }
  return { rule: RULE, findings, notices: [] };
}

/**
 * The artifacts of a project that do not lie under the toolchain's
 * `artifactRoot`: the artifact steps would check a file the build did not
 * write.
 */
function strayArtifacts(
  project: ShapedProject,
  toolchain: Toolchain,
): Finding[] {
  const root = toolchain.artifactRoot;
  if (root === undefined) return [];
  return (project.artifacts ?? [])
    .map((artifact) => artifact.path)
    .filter((path) => !posix.normalize(path).startsWith(`${root}/`))
    .map((path) => ({
      file: 'harness.config.ts',
      message: `the artifact ${path} of ${project.name} is not under ${root}/, where the ${toolchain.id} build writes; the budget, validate and interface steps would check another file`,
    }));
}

/** The files of a project that match the toolchain's `strays` and are not one of its `configs`. */
function strayConfigs(
  path: string,
  toolchain: Toolchain,
  files: readonly string[],
): Finding[] {
  const prefix = path === '.' ? '' : `${path}/`;
  const globs = (toolchain.strays ?? []).map((glob) => new Bun.Glob(glob));
  return files
    .filter((file) => file.startsWith(prefix))
    .map((file) => file.slice(prefix.length))
    .filter(
      (file) =>
        !toolchain.configs.includes(file) &&
        globs.some((glob) => glob.match(file)),
    )
    .map((file) => ({
      file: `${prefix}${file}`,
      message: `a config file beside the shape's (${toolchain.configs.join(', ')}): the tool reads it instead of or on top of the shape's copy; remove it`,
    }));
}

/**
 * A project file as the shape renders it for a project named `app`;
 * undefined when the shape has no such file.
 */
export async function shapeFile(
  shape: ShapeName,
  path: string,
  app: string,
): Promise<string | undefined> {
  const dir = join(SHAPES_DIR, shape, 'project');
  for (const candidate of [path, `${path}.tmpl`]) {
    const text = await readFile(join(dir, candidate), 'utf8').catch(
      () => undefined,
    );
    if (text !== undefined)
      return render(text, { app }, `${shape}/project/${candidate}`);
  }
  return undefined;
}

/** How a product's copy of a config differs from the shape's, as findings. */
export function configDrift(
  file: string,
  shaped: string,
  own: string,
  narrowable: readonly string[],
): Finding[] {
  if (!file.endsWith('.toml'))
    return shaped.trimEnd() === own.trimEnd()
      ? []
      : [{ file, message: "differs from the shape's copy" }];
  let mine: unknown;
  try {
    mine = Bun.TOML.parse(own);
  } catch (error) {
    return [
      {
        file,
        message: `does not parse: ${error instanceof Error ? error.message : String(error)}`,
      },
    ];
  }
  const productKeys = productLists(shaped);
  const isProducts = (key: string): boolean =>
    productKeys.some((mark) => key === mark || key.startsWith(`${mark}.`));
  const want = leaves(Bun.TOML.parse(shaped));
  const have = leaves(mine);
  const findings: Finding[] = [];
  for (const [key, value] of want) {
    if (isProducts(key)) continue;
    const given = have.get(key);
    if (given === undefined)
      findings.push({
        file,
        message: `${key} is missing; the shape sets ${show(value)}`,
      });
    else if (
      show(given) !== show(value) &&
      !(narrowable.includes(key) && isSubset(given, value))
    )
      findings.push({
        file,
        message: `${key} is ${show(given)}; the shape sets ${show(value)}${narrowable.includes(key) ? ' (a product may only remove entries)' : ''}`,
      });
  }
  for (const key of have.keys())
    if (!want.has(key) && !isProducts(key))
      findings.push({
        file,
        message: `${key} is not in the shape; a product fills only the lists marked as its own`,
      });
  return findings;
}

/** Both are lists, and every entry of `given` is one of `value`. */
function isSubset(given: unknown, value: unknown): boolean {
  if (!Array.isArray(given) || !Array.isArray(value)) return false;
  const allowed = new Set(value.map(show));
  return given.every((entry) => allowed.has(show(entry)));
}

/**
 * The dotted keys a `# product:` comment marks in a TOML file: the next key
 * after the comment, set or commented out.
 */
export function productLists(text: string): string[] {
  const marked: string[] = [];
  let table = '';
  let pending = false;
  for (const line of text.split('\n')) {
    const header = TABLE.exec(line);
    if (header !== null) {
      table = unquote(header[1] ?? '');
      pending = false;
      continue;
    }
    if (PRODUCT_MARK.test(line)) {
      pending = true;
      continue;
    }
    if (!pending) continue;
    if (line.trim() === '') {
      pending = false;
      continue;
    }
    const key = KEY.exec(line);
    if (key === null) continue;
    const name = unquote(key[2] ?? '');
    marked.push(table === '' ? name : `${table}.${name}`);
    pending = false;
  }
  return marked;
}

/** Every non-table value of a parsed TOML document by its dotted key. */
function leaves(value: unknown, prefix = ''): Map<string, unknown> {
  const found = new Map<string, unknown>();
  if (!isRecord(value)) return found;
  for (const [key, child] of Object.entries(value)) {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    if (isRecord(child))
      for (const [inner, leaf] of leaves(child, path)) found.set(inner, leaf);
    else found.set(path, child);
  }
  return found;
}

function show(value: unknown): string {
  return JSON.stringify(value);
}

function unquote(key: string): string {
  return key
    .split('.')
    .map((part) => part.trim().replace(/^"(.*)"$/u, '$1'))
    .join('.');
}
