/**
 * The product's thin stubs (docs/plan/inheritance.md, section 5), rendered
 * from the shape files under `shapes/` with the product's facts and the
 * harness version that renders them:
 *
 *   loopfactory stubs [--write [--sha <sha>] [--forgejo]]
 *
 * A file whose shape template holds an app block (`loopfactory:app-start`
 * to `loopfactory:app-end`) is generated: `CODEOWNERS`, the PR and issue
 * templates, the CI stub and `bunfig.toml` (the registry of the harness
 * package's scope). `check` (rule `stubs`) compares each with what
 * the installed harness renders, outside the app block. Without `--write`
 * the command prints the same comparison; with it, it writes the generated
 * files again and keeps each file's app block. `--sha` moves the CI stub to
 * another harness commit; without it the stub keeps its own.
 *
 * The CI stub is GitHub's (`.github/workflows/check.yml`) unless the product
 * has Forgejo's (`.forgejo/workflows/check.yml`), which `--forgejo` writes for
 * the first time; a product that has both keeps both in sync. Forgejo's runs
 * the installed harness itself and names no commit. Every other
 * shape file is written once by `new-app` and then belongs to the product.
 * A template named `*.tmpl` is written without that suffix, so no tool of the
 * harness loads a shape's TypeScript or config file as its own.
 *
 * Exit codes: 0 in sync or written; 1 drift, a Forgejo workflow written by
 * hand that `--write` keeps, or not a product repo; 2 usage error.
 */
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { Io } from './check.ts';
import { readPins, readWorkflowPin } from './check/pins.ts';
import { isRecord } from './check/shared.ts';
import { CI_STUBS, appBlockProblem, lostBy, namesakes } from './ci-stub.ts';
import type { Server } from './ci-stub.ts';
import {
  HARNESS_PACKAGE,
  HARNESS_SCOPE,
  SHAPES_DIR,
  harnessFacts,
} from './harness-facts.ts';
import type { HarnessFacts } from './harness-facts.ts';
import { staticConfig } from './placement/static-config.ts';
import { parseProduct, shapeDefinition, shapedProjects } from './shape.ts';
import type { Product, ShapedProject } from './shape.ts';
import type { ToolchainId } from './toolchains/toolchain.ts';

const USAGE = 'usage: loopfactory stubs [--write [--sha <sha>] [--forgejo]]';
const APP_START = 'loopfactory:app-start';
const APP_END = 'loopfactory:app-end';
const PLACEHOLDER = /\{\{([A-Za-z]+)\}\}/g;
const FULL_SHA = /^[0-9a-f]{40}$/;
const CI_FILES: ReadonlySet<string> = new Set(Object.values(CI_STUBS));
const BUNFIG_FILE = 'bunfig.toml';
/** What the app block may set: `[test]` can do no more than a test file. */
const BUNFIG_KEYS: ReadonlySet<string> = new Set(['install', 'test']);
/** None of these runs code or says where packages come from. */
const INSTALL_KEYS: ReadonlySet<string> = new Set([
  'exact',
  'frozenLockfile',
  'linker',
  'minimumReleaseAge',
  'minimumReleaseAgeExcludes',
  'scopes',
]);

export async function stubs(
  args: readonly string[],
  io: Io,
  root = process.cwd(),
): Promise<number> {
  const options = parseStubsArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const input = await productStubInput(root, options.sha, options.forgejo);
  if (typeof input === 'string') {
    io.error(`stubs: ${input}`);
    return 1;
  }
  const generated = await generatedFiles(input);
  if (options.write) {
    let kept = false;
    for (const [path, content] of generated) {
      const existing = await readText(join(root, path));
      const written =
        existing === undefined ? content : withAppBlockOf(content, existing);
      const lost =
        path === CI_STUBS.forgejo && existing !== undefined
          ? lostBy(written, existing, isGenerated(existing))
          : [];
      if (lost.length > 0) {
        kept = true;
        io.error(
          `stubs: kept ${path}: writing it would lose what is there by hand (${lost.map((job) => `job ${job}`).join(', ')}). Move the file away, run this again, then put jobs of your own between its app markers`,
        );
        continue;
      }
      await Bun.write(join(root, path), written);
      io.log(`stubs: wrote ${path}`);
    }
    if (options.forgejo === true && generated.has(CI_STUBS.github))
      io.log(
        `stubs: Forgejo does not run ${CI_STUBS.github} beside its own; delete it unless the product is on GitHub too`,
      );
    return kept ? 1 : 0;
  }
  const drift = await stubDrift(root, generated);
  for (const line of drift) io.log(`stubs: ${line}`);
  return drift.length === 0 ? 0 : 1;
}

export function parseStubsArgs(
  args: readonly string[],
): StubsOptions | undefined {
  let write = false;
  let forgejo = false;
  let sha: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--write') write = true;
    else if (arg === '--forgejo') forgejo = true;
    else if (arg === '--sha' && FULL_SHA.test(args[index + 1] ?? '')) {
      sha = args[index + 1];
      index += 1;
    } else return undefined;
  }
  if ((sha !== undefined || forgejo) && !write) return undefined;
  return {
    write,
    ...(sha === undefined ? {} : { sha }),
    ...(forgejo ? { forgejo } : {}),
  };
}

/**
 * What a product repo renders its stubs from: its product block, projects
 * and package name, the CI stub's harness commit (or `sha`) and the
 * installed harness. `forgejo` adds Forgejo's CI stub to those it has. A
 * string says why it cannot.
 */
export async function productStubInput(
  root: string,
  sha?: string,
  forgejo = false,
): Promise<StubInput | string> {
  const pins = await readPins(root);
  if (pins.packagePin === undefined)
    return `no ${HARNESS_PACKAGE} dependency in package.json: not a product repo`;
  // Read, never imported: `new-app --into` renders a host's stubs with it.
  const config = staticConfig(
    (await readText(join(root, 'harness.config.ts'))) ?? '',
  );
  const product = parseProduct(config?.product);
  if (product === undefined)
    return 'harness.config.ts has no product block of plain literals';
  const projects = shapedProjects({
    projects: config?.projects,
  });
  const commit = sha ?? (await readWorkflowPin(root))?.sha;
  const [onGithub, onForgejo] = await Promise.all([
    Bun.file(join(root, CI_STUBS.github)).exists(),
    Bun.file(join(root, CI_STUBS.forgejo)).exists(),
  ]);
  const servers: Server[] = forgejo || onForgejo ? ['forgejo'] : [];
  if (onGithub || servers.length === 0) servers.push('github');
  if (commit === undefined && servers.includes('github'))
    return 'the CI stub names no harness commit; pass --sha <sha>';
  const manifest = await readJson(join(root, 'package.json'));
  const app = isRecord(manifest) ? manifest.name : undefined;
  if (typeof app !== 'string') return 'package.json has no name';
  const packageRef = pins.packagePin.split('#')[1] ?? '';
  return {
    app,
    product,
    projects,
    sha: commit ?? '',
    servers,
    ...(FULL_SHA.test(packageRef) ? { pinsCommit: true } : {}),
    harness: await harnessFacts(),
  };
}

/** The generated files of a product, path to content, with empty app blocks. */
export async function generatedFiles(
  input: StubInput,
): Promise<Map<string, string>> {
  const base = await renderBase(input);
  return new Map([...base].filter(([, content]) => isGenerated(content)));
}

/**
 * One line per generated file that is missing or differs outside its app
 * block, is a CI stub whose app block does more than add jobs, or shares the
 * name of its status with another workflow.
 */
export async function stubDrift(
  root: string,
  generated: ReadonlyMap<string, string>,
): Promise<string[]> {
  const drift: string[] = [];
  for (const [path, content] of generated) {
    const actual = await readText(join(root, path));
    if (actual === undefined) {
      drift.push(`${path}: missing; run \`loopfactory stubs --write\``);
      continue;
    }
    const line = firstDifference(content, actual);
    if (line !== undefined)
      drift.push(
        `${path}:${line}: differs from what the pinned harness generates outside the app block; run \`loopfactory stubs --write\``,
      );
    else if (CI_FILES.has(path)) {
      const problem = appBlockProblem(content, actual);
      if (problem !== undefined)
        drift.push(
          `${path}: the app block ${problem}; it may only hold jobs of its own`,
        );
    } else if (path === BUNFIG_FILE) {
      const problem = bunfigAppBlockProblem(content, actual);
      if (problem !== undefined)
        drift.push(
          `${path}: the app block ${problem}; it may only add [test] and, under [install], ${[...INSTALL_KEYS].join(', ')}`,
        );
    }
  }
  for (const server of ['github', 'forgejo'] as const)
    if (generated.has(CI_STUBS[server]))
      drift.push(...(await namesakes(root, server)));
  return drift;
}

/**
 * Every file of a new repo: the base, the repo pieces of the first project's
 * shape and each project's pieces at its path (`pieces`: the shape's, by
 * default). A root project's `package.json` is merged into the base one.
 */
export async function renderRepo(
  input: StubInput,
  pieces: (
    input: StubInput,
    entry: ShapedProject,
  ) => Promise<Map<string, string>> = renderProject,
): Promise<Map<string, string>> {
  const shared = values(input);
  const files = await renderBase(input);
  const first = input.projects[0];
  if (first !== undefined)
    for (const [path, content] of await renderDir(
      join(SHAPES_DIR, first.shape, 'repo'),
      shared,
    ))
      files.set(path, content);
  for (const entry of input.projects)
    for (const [path, content] of await pieces(input, entry))
      files.set(path, merged(path, files.get(path), content));
  const manifest = files.get('package.json');
  if (manifest !== undefined)
    files.set(
      'package.json',
      withAcceptancePackage(manifest, input.projects, input.harness),
    );
  return files;
}

/** The files of `shapes/base`, with the CI stubs of the product's servers only. */
async function renderBase(input: StubInput): Promise<Map<string, string>> {
  const files = await renderDir(join(SHAPES_DIR, 'base'), values(input));
  const { servers = ['github'] } = input;
  for (const server of ['github', 'forgejo'] as const)
    if (!servers.includes(server)) files.delete(CI_STUBS[server]);
  return files;
}

/**
 * The repo's root `package.json` with `playwright-core` as a dev dependency
 * when a project's shape has web acceptance: an optional peer of the harness,
 * so the repo that runs the suites names it. An entry of the repo's own stays.
 */
export function withAcceptancePackage(
  manifest: string,
  projects: readonly ShapedProject[],
  harness: Pick<HarnessFacts, 'playwrightVersion'>,
): string {
  const web = projects.some(
    ({ shape, path }) =>
      shapeDefinition(shape).acceptance?.(path).adapter === 'web',
  );
  const record: unknown = JSON.parse(manifest);
  if (!web || !isRecord(record)) return manifest;
  const named = [record.dependencies, record.devDependencies].some(
    (list) => isRecord(list) && list['playwright-core'] !== undefined,
  );
  if (named) return manifest;
  return mergeJson(
    manifest,
    JSON.stringify({
      devDependencies: { 'playwright-core': harness.playwrightVersion },
    }),
  );
}

/** A root `package.json` merges into the base one and a root `.gitignore` adds its lines; anything else replaces. */
function merged(path: string, base: string | undefined, extra: string): string {
  if (base === undefined) return extra;
  if (path === 'package.json') return mergeJson(base, extra);
  if (path === '.gitignore') return mergeLines(base, extra);
  return extra;
}

/**
 * The project pieces of one project, at its path, and the pieces of the Bun
 * project its shape nests (`shapes/<shape>/web/` at `<path>/web`).
 */
export async function renderProject(
  input: StubInput,
  entry: ShapedProject,
): Promise<Map<string, string>> {
  const filled = values({ ...input, app: entry.name });
  const rendered = await renderDir(
    join(SHAPES_DIR, entry.shape, 'project'),
    filled,
  );
  const { web } = shapeDefinition(entry.shape);
  if (web !== undefined)
    for (const [path, content] of await renderDir(
      join(SHAPES_DIR, entry.shape, web),
      filled,
    ))
      rendered.set(`${web}/${path}`, content);
  return new Map(
    [...rendered].map(([path, content]) => [
      entry.path === '.' ? path : `${entry.path}/${path}`,
      content,
    ]),
  );
}

export function isGenerated(content: string): boolean {
  return content.includes(APP_START) && content.includes(APP_END);
}

/** `generated` with the app block of `existing` put in; unchanged when `existing` has none. */
export function withAppBlockOf(generated: string, existing: string): string {
  const own = appBlock(existing);
  if (own === undefined) return generated;
  const lines = generated.split('\n');
  const start = lines.findIndex((line) => line.includes(APP_START));
  const end = lines.findIndex((line) => line.includes(APP_END));
  if (start === -1 || end < start) return generated;
  return [...lines.slice(0, start + 1), ...own, ...lines.slice(end)].join('\n');
}

/** The 1-based line of `actual` where it first differs from `expected` outside the app block. */
export function firstDifference(
  expected: string,
  actual: string,
): number | undefined {
  const want = outsideAppBlock(expected);
  const got = outsideAppBlock(actual);
  for (let index = 0; index < Math.max(want.length, got.length); index += 1) {
    const [wantLine, gotLine] = [want[index], got[index]];
    if (wantLine?.text !== gotLine?.text)
      return (gotLine ?? got.at(-1))?.line ?? 1;
  }
  return undefined;
}

function outsideAppBlock(
  text: string,
): { readonly line: number; readonly text: string }[] {
  const lines = text.split('\n').map((line, index) => ({
    line: index + 1,
    text: line,
  }));
  const start = lines.findIndex((entry) => entry.text.includes(APP_START));
  const end = lines.findIndex((entry) => entry.text.includes(APP_END));
  if (start === -1 || end < start) return lines;
  return [...lines.slice(0, start + 1), ...lines.slice(end)];
}

function appBlock(text: string): string[] | undefined {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.includes(APP_START));
  const end = lines.findIndex((line) => line.includes(APP_END));
  return start === -1 || end < start ? undefined : lines.slice(start + 1, end);
}

/** The placeholder values of a product. */
function values(input: StubInput): Record<string, string> {
  return {
    app: input.app,
    shape: input.projects[0]?.shape ?? 'bun-web',
    languages: languages(input.projects),
    checkLint: checkLintLine(input.projects),
    agentLintDuty:
      checkLintLine(input.projects) === ''
        ? ''
        : "- Agents leave zero lint warnings, whatever `check.lint` says; `'warn'` is for people's edits.",
    acceptanceLine: acceptanceLine(input.projects),
    summary: input.product.summary,
    domain: input.product.domain,
    dataBoundary: input.product.dataBoundary,
    summaryTs: tsString(input.product.summary),
    domainTs: tsString(input.product.domain),
    dataBoundaryTs: tsString(input.product.dataBoundary),
    owner: input.product.owner,
    harnessRepo: input.harness.repo,
    harnessPackage: HARNESS_PACKAGE,
    harnessScope: HARNESS_SCOPE,
    harnessRegistry: input.harness.registry,
    version: input.harness.version,
    bunVersion: input.harness.bunVersion,
    typesBunVersion: input.harness.typesBunVersion,
    sha: input.sha,
    tagComment: input.pinsCommit === true ? '' : ` # v${input.harness.version}`,
    projectOwners: input.projects
      .filter((entry) => entry.path !== '.')
      .map((entry) => `/${entry.path}/ @${input.product.owner}`)
      .join('\n'),
  };
}

/**
 * The `check.lint` line of a new repo's `harness.config.ts`; none at the
 * default `error`. The level is the repo's, so the strictest shape decides:
 * one project of ours keeps the whole repo at `error`.
 */
function checkLintLine(projects: readonly ShapedProject[]): string {
  const levels = projects.map((entry) => shapeDefinition(entry.shape).lint);
  if (levels.length === 0 || levels.includes('error')) return '';
  return "  check: { lint: 'warn' },";
}

/** The languages line of a new repo's `AGENTS.md`, one entry per toolchain; Bun without a project. */
function languages(projects: readonly ShapedProject[]): string {
  const ids = new Set(
    projects.flatMap((entry) => shapeDefinition(entry.shape).toolchains),
  );
  if (ids.size === 0) ids.add('bun');
  return [...ids].map((id) => LANGUAGES[id]).join('; ');
}

const LANGUAGES: Readonly<Record<ToolchainId, string>> = {
  bun: 'Bun and TypeScript',
  cargo: 'Rust as a wasm component',
  'rust-native': 'Rust (native)',
};

/** The acceptance line of a new repo's `AGENTS.md`: suites only where a shape has an adapter. */
function acceptanceLine(projects: readonly ShapedProject[]): string {
  const runnable =
    projects.length === 0 ||
    projects.some(
      (entry) => shapeDefinition(entry.shape).acceptance !== undefined,
    );
  return runnable
    ? '- Acceptance: sentences in `docs/specs/`, suites in `acceptance/`, run with\n  `bunx loopfactory acceptance`.'
    : '- Acceptance: sentences in `docs/specs/`; this shape has no acceptance runner yet.';
}

/** A TypeScript string literal in the formatter's quotes: single, unless the text holds more of them. */
export function tsString(text: string): string {
  const singles = text.split("'").length;
  const doubles = text.split('"').length;
  const quote = singles > doubles ? '"' : "'";
  const escaped = text
    .replaceAll('\\', '\\\\')
    .replaceAll(quote, `\\${quote}`)
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
  return `${quote}${escaped}${quote}`;
}

/** Every file under `dir`, relative path to content with the placeholders filled. */
async function renderDir(
  dir: string,
  filled: Readonly<Record<string, string>>,
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const path of await filesUnder(dir))
    files.set(
      relative(dir, path).replace(/\.tmpl$/, ''),
      render(await readFile(path, 'utf8'), filled, relative(SHAPES_DIR, path)),
    );
  return files;
}

/** Fills the placeholders; a line that is only an empty placeholder goes away. */
export function render(
  template: string,
  filled: Readonly<Record<string, string>>,
  where = 'template',
): string {
  const lines = template.split('\n').flatMap((line) => {
    const only = /^\{\{([A-Za-z]+)\}\}$/.exec(line);
    if (only !== null && filled[only[1] ?? ''] === '') return [];
    return [line];
  });
  return lines.join('\n').replaceAll(PLACEHOLDER, (_match, key: string) => {
    const value = filled[key];
    if (value === undefined)
      throw new Error(`${where}: unknown placeholder {{${key}}}`);
    return value;
  });
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted();
}

/** The lines of `base`, then those of `extra` that `base` lacks. */
export function mergeLines(base: string, extra: string): string {
  const have = new Set(base.split('\n'));
  const added = extra
    .split('\n')
    .filter((line) => line !== '' && !have.has(line));
  return `${base.replace(/\n*$/, '\n')}${added.map((line) => `${line}\n`).join('')}`;
}

/** `extra` merged into `base`, both JSON objects; nested objects merge, other values from `extra`. */
export function mergeJson(base: string, extra: string): string {
  const merged = mergeRecords(JSON.parse(base), JSON.parse(extra));
  return `${JSON.stringify(merged, undefined, 2)}\n`;
}

function mergeRecords(base: unknown, extra: unknown): unknown {
  if (!isRecord(base) || !isRecord(extra)) return extra;
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(extra))
    merged[key] = key in base ? mergeRecords(base[key], value) : value;
  return merged;
}

async function readJson(path: string): Promise<unknown> {
  const text = await readText(path);
  return text === undefined ? undefined : JSON.parse(text);
}

async function readText(path: string): Promise<string | undefined> {
  const file = Bun.file(path);
  return (await file.exists()) ? file.text() : undefined;
}

/**
 * What the app block of `bunfig.toml` changes beside `[test]`, the
 * `INSTALL_KEYS` and scopes of its own. A `preload`, `[run]` or
 * `[install.security]` would run code before `check`; another scope with the
 * token of a generated one would send that token to a host of its choice.
 */
function bunfigAppBlockProblem(
  generated: string,
  actual: string,
): string | undefined {
  const got = parsedToml(actual);
  if (got === undefined) return 'makes the file unreadable';
  const keys = Object.keys(got).filter((key) => !BUNFIG_KEYS.has(key));
  if (keys.length > 0) return `sets the top-level keys ${keys.join(', ')}`;
  const install = isRecord(got.install) ? got.install : {};
  const installKeys = Object.keys(install).filter(
    (key) => !INSTALL_KEYS.has(key),
  );
  if (installKeys.length > 0)
    return `sets the [install] keys ${installKeys.join(', ')}`;
  return scopesProblem(scopesOf(parsedToml(generated)), scopesOf(got));
}

function scopesProblem(
  generated: Record<string, unknown>,
  actual: Record<string, unknown>,
): string | undefined {
  const names = new Set(Object.keys(generated).map(scopeName));
  const tokens = new Set(JSON.stringify(generated).match(/\$\w+/g));
  for (const [scope, entry] of Object.entries(actual)) {
    if (Object.hasOwn(generated, scope)) {
      if (!Bun.deepEquals(generated[scope], entry))
        return `changes the generated scope ${scope}`;
      continue;
    }
    if (names.has(scopeName(scope)))
      return `names a generated scope again (${scope})`;
    const text = JSON.stringify(entry).replaceAll(/\$\{(\w+)\}/g, '$$$1');
    const used = (text.match(/\$\w+/g) ?? []).find((one) => tokens.has(one));
    if (used !== undefined)
      return `gives the scope ${scope} the harness's token ${used}`;
  }
  return undefined;
}

/** A scope as Bun reads it: `nielshen` and `@nielshen/x` are `@nielshen` too. */
function scopeName(scope: string): string {
  return scope.replace(/^@/, '').replace(/\/.*$/s, '').toLowerCase();
}

function scopesOf(bunfig: Record<string, unknown> | undefined) {
  const install = isRecord(bunfig?.install) ? bunfig.install : {};
  return isRecord(install.scopes) ? install.scopes : {};
}

function parsedToml(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = Bun.TOML.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

interface StubsOptions {
  readonly write: boolean;
  readonly sha?: string;
  readonly forgejo?: boolean;
}

export interface StubInput {
  readonly app: string;
  readonly product: Product;
  readonly projects: readonly ShapedProject[];
  /** The harness commit GitHub's CI stub pins; empty without one. */
  readonly sha: string;
  /** Where the product lives, one CI stub each; GitHub by default. */
  readonly servers?: readonly Server[];
  /**
   * The product pins a commit, not a tag (before the harness's first tag):
   * the CI stub then carries no tag comment after the SHA.
   */
  readonly pinsCommit?: true;
  readonly harness: HarnessFacts;
}
