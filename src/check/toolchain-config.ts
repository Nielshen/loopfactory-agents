/**
 * The `toolchain-config` rule (ADR 0013; docs/plan/build/step-22-toolchains.md):
 * a language's config files that cannot extend a shared base are copies of
 * what the project's shape renders, so a product cannot quietly loosen
 * them. For each shaped project of `harness.config.ts` and each file its
 * toolchain module lists in `configs`:
 *
 * - the file must exist;
 * - a TOML file must set every key the shape sets to the shape's value, and
 *   no key the shape does not set. Three exceptions: a key under a
 *   `# product:` comment in the shape is the product's own list, any value
 *   goes; a list the module names in `narrowable` may lose entries, and one
 *   it names in `extendable` may gain entries, both stricter (fewer allowed
 *   licences, one more banned crate);
 * - a member config (`crates/domain/clippy.toml`) is held to the same when
 *   the project has that member, from the shape's `members/` copy when the
 *   shape does not render the member;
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
  for (const project of projects)
    for (const id of shapeDefinition(project.shape).toolchains) {
      const toolchain = toolchainById(id);
      if (toolchain !== undefined)
        findings.push(
          ...(await projectFindings(root, project, toolchain, files)),
        );
    }
  return { rule: RULE, findings, notices: [] };
}

/** The findings of one toolchain's configs in one project. */
async function projectFindings(
  root: string,
  project: ShapedProject,
  toolchain: Toolchain,
  files: readonly string[],
): Promise<Finding[]> {
  const findings = [
    ...strayConfigs(project.path, toolchain, files),
    ...strayArtifacts(project, toolchain),
  ];
  const members = heldMembers(project.path, toolchain, files);
  for (const config of [...toolchain.configs, ...members]) {
    const shaped = await shapeFile(project.shape, config, project.name);
    if (shaped === undefined) continue;
    const file = project.path === '.' ? config : `${project.path}/${config}`;
    const own = await readFile(join(root, file), 'utf8').catch(() => undefined);
    if (own === undefined) {
      findings.push({
        file,
        message: members.includes(config)
          ? `missing: the shape ${project.shape} writes one for this crate; copy shapes/${project.shape}/project/${config}`
          : `missing: the shape ${project.shape} writes it`,
      });
      continue;
    }
    const name = posix.basename(config);
    findings.push(
      ...configDrift(file, shaped, own, {
        narrowable:
          toolchain.narrowable?.[config] ?? toolchain.narrowable?.[name],
        extendable:
          toolchain.extendable?.[config] ?? toolchain.extendable?.[name],
      }),
    );
  }
  return findings;
}

/**
 * The artifacts of a project that do not lie under the toolchain's
 * `artifactRoot`, or set an option the toolchain does not support
 * (`interfaceSnapshot` on `rust-native`).
 */
function strayArtifacts(
  project: ShapedProject,
  toolchain: Toolchain,
): Finding[] {
  const root = toolchain.artifactRoot;
  if (root === undefined) return [];
  const findings: Finding[] = [];
  for (const artifact of project.artifacts ?? []) {
    if (!posix.normalize(artifact.path).startsWith(`${root}/`))
      findings.push({
        file: 'harness.config.ts',
        message: `the artifact ${artifact.path} of ${project.name} is not under ${root}/, where the ${toolchain.id} build writes; the artifact steps would check another file`,
      });
    if (
      toolchain.id === 'rust-native' &&
      artifact.interfaceSnapshot !== undefined
    )
      findings.push({
        file: 'harness.config.ts',
        message: `the artifact ${artifact.path} of ${project.name} sets interfaceSnapshot, which ${toolchain.id} does not support (native binaries have no WIT interface); remove interfaceSnapshot`,
      });
  }
  return findings;
}

/** The files of a project that match the toolchain's `strays` and are not one of its `configs`. */
function strayConfigs(
  path: string,
  toolchain: Toolchain,
  files: readonly string[],
): Finding[] {
  const prefix = path === '.' ? '' : `${path}/`;
  const globs = (toolchain.strays ?? []).map((glob) => new Bun.Glob(glob));
  const owned = new Set([
    ...toolchain.configs,
    ...heldMembers(path, toolchain, files),
  ]);
  return files
    .filter((file) => file.startsWith(prefix))
    .map((file) => file.slice(prefix.length))
    .filter(
      (file) => !owned.has(file) && globs.some((glob) => glob.match(file)),
    )
    .map((file) => ({
      file: `${prefix}${file}`,
      message: `a config file beside the shape's (${toolchain.configs.join(', ')}): the tool reads it instead of or on top of the shape's copy; remove it`,
    }));
}

/** The toolchain's member configs whose member the project holds (a manifest in its directory). */
function heldMembers(
  path: string,
  toolchain: Toolchain,
  files: readonly string[],
): string[] {
  const prefix = path === '.' ? '' : `${path}/`;
  const held = new Set(files);
  return (toolchain.memberConfigs ?? []).filter((config) =>
    toolchain.markers.some((marker) =>
      held.has(`${prefix}${posix.join(posix.dirname(config), marker)}`),
    ),
  );
}

/**
 * A project file as the shape renders it for a project named `app`, or as
 * the shape keeps it for a member it does not render (`members/`);
 * undefined when the shape has no such file.
 */
export async function shapeFile(
  shape: ShapeName,
  path: string,
  app: string,
): Promise<string | undefined> {
  for (const part of ['project']) {
    const dir = join(SHAPES_DIR, shape, part);
    for (const candidate of [path, `${path}.tmpl`]) {
      const text = await readFile(join(dir, candidate), 'utf8').catch(
        () => undefined,
      );
      if (text !== undefined)
        return render(text, { app }, `${shape}/${part}/${candidate}`);
    }
  }
  return undefined;
}

/** How a product's copy of a config differs from the shape's, as findings. */
export function configDrift(
  file: string,
  shaped: string,
  own: string,
  lists: ConfigLists = {},
): Finding[] {
  const narrowable = lists.narrowable ?? [];
  const extendable = lists.extendable ?? [];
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
      !(narrowable.includes(key) && isSubset(given, value)) &&
      !(extendable.includes(key) && isSubset(value, given))
    )
      findings.push({
        file,
        message: `${key} is ${show(given)}; the shape sets ${show(value)}${listNote(key, narrowable, extendable)}`,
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

/** What a product may do with the list at `key`, as a note to its finding. */
function listNote(
  key: string,
  narrowable: readonly string[],
  extendable: readonly string[],
): string {
  if (narrowable.includes(key)) return ' (a product may only remove entries)';
  if (extendable.includes(key))
    return " (a product may only add entries; the shape's stay)";
  return '';
}

/** Both are lists, and every entry of `part` is one of `whole`, key order inside an entry aside. */
function isSubset(part: unknown, whole: unknown): boolean {
  if (!Array.isArray(part) || !Array.isArray(whole)) return false;
  const allowed = new Set(whole.map(canonical));
  return part.every((entry) => allowed.has(canonical(entry)));
}

/** A value as JSON with the keys of every table sorted. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    isRecord(inner)
      ? Object.fromEntries(
          Object.entries(inner).toSorted(([left], [right]) =>
            left < right ? -1 : 1,
          ),
        )
      : inner,
  );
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

/** The lists of a config a product may shorten or lengthen (the toolchain's `narrowable` and `extendable`). */
interface ConfigLists {
  readonly narrowable?: readonly string[] | undefined;
  readonly extendable?: readonly string[] | undefined;
}
