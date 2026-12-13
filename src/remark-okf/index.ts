/**
 * The two OKF rules of the docs linter (docs/plan/layout.md, section 3), as one remark
 * plugin. OKF 0.2: every `.md` file of the bundle except `index.md` and
 * `log.md` has YAML frontmatter with a non-empty `type` (`okf-type`). House
 * rules (`okf-index`): an `index.md` has no frontmatter (the bundle root may
 * state `okf_version`); every directory has an `index.md` that links each
 * file and subdirectory in it; `log.md` headings are `YYYY-MM-DD` dates; a
 * link never starts with `/`. A rule sees one file, so the directory rule
 * works from both sides: an index reports what it misses, a file reports a
 * directory without an index or an index that does not list it.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { remark } from 'remark';
import remarkFrontmatter from 'remark-frontmatter';
import { lintRule } from 'unified-lint-rule';

const ORIGIN = 'remark-okf';
const DOCS =
  'https://github.com/Nielshen/loopfactory-agents/blob/main/docs/plan/layout.md';
const RESERVED = new Set(['index.md', 'log.md']);
const DATE_HEADING = /^(\d{4})-(\d{2})-(\d{2})(?:\s|$)/;

/** `okf-type`: a concept file has frontmatter with a non-empty `type`. */
export const okfType = lintRule<MdNode>(
  { origin: `${ORIGIN}:okf-type`, url: DOCS },
  (tree, file, options) => {
    const path = resolve(file.cwd, file.path);
    if (
      !inBundle(path, bundleOf(options, file.cwd)) ||
      RESERVED.has(basename(path))
    )
      return;
    const yaml = frontmatter(tree);
    if (yaml === undefined) {
      file.message(
        'no frontmatter: a doc needs YAML frontmatter with a non-empty `type`',
      );
      return;
    }
    const parsed = parseYaml(yaml.value ?? '');
    if (parsed instanceof Error) {
      file.message(
        `frontmatter does not parse: ${parsed.message}`,
        yaml.position,
      );
      return;
    }
    const type = isRecord(parsed) ? parsed.type : undefined;
    if (typeof type !== 'string' || type.trim() === '') {
      file.message('frontmatter has no non-empty `type`', yaml.position);
    }
  },
);

/** `okf-index`: index frontmatter, complete indexes, relative links, dated log headings. */
export const okfIndex = lintRule<MdNode>(
  { origin: `${ORIGIN}:okf-index`, url: DOCS },
  (tree, file, options) => {
    const bundle = bundleOf(options, file.cwd);
    const path = resolve(file.cwd, file.path);
    if (!inBundle(path, bundle)) return;
    const dir = dirname(path);
    const name = basename(path);
    for (const link of links(tree)) {
      if (link.url?.startsWith('/') === true) {
        file.message(
          `link ${link.url} starts with /: links between docs are relative`,
          link.position,
        );
      }
    }
    if (name === 'index.md') {
      checkIndexFrontmatter(tree, file, dir === bundle);
      for (const missing of unlisted(dir, linkedPaths(dir, tree))) {
        file.message(`index.md does not list ${missing}`);
      }
      if (dir !== bundle) checkListedIn(dirname(dir), dir, file);
      return;
    }
    if (name === 'log.md') checkLogHeadings(tree, file);
    checkListedIn(dir, path, file);
  },
);

function checkIndexFrontmatter(
  tree: MdNode,
  file: LintFile,
  isRoot: boolean,
): void {
  const yaml = frontmatter(tree);
  if (yaml === undefined) return;
  if (!isRoot) {
    file.message('index.md carries no frontmatter', yaml.position);
    return;
  }
  const parsed = parseYaml(yaml.value ?? '');
  const keys = isRecord(parsed) ? Object.keys(parsed) : [];
  if (parsed instanceof Error || keys.some((key) => key !== 'okf_version')) {
    file.message(
      'the root index.md frontmatter may state only okf_version',
      yaml.position,
    );
  }
}

/** Reports when `dir` has no `index.md` or its index does not link `target`. */
function checkListedIn(dir: string, target: string, file: LintFile): void {
  const index = join(dir, 'index.md');
  let text: string;
  try {
    text = readFileSync(index, 'utf8');
  } catch {
    file.message(`directory ${basename(dir)}/ has no index.md`);
    return;
  }
  if (!linkedPaths(dir, parse(text)).has(target)) {
    file.message(`not listed in ${basename(dir)}/index.md`);
  }
}

function checkLogHeadings(tree: MdNode, file: LintFile): void {
  for (const heading of (tree.children ?? []).filter(
    (node) => node.type === 'heading' && node.depth === 2,
  )) {
    const text = plainText(heading);
    if (!isDate(text))
      file.message(
        `log heading "${text}" does not start with a YYYY-MM-DD date`,
        heading.position,
      );
  }
}

function isDate(text: string): boolean {
  const match = DATE_HEADING.exec(text);
  if (match === null) return false;
  const [year, month, day] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** Files (`*.md` except `index.md`) and subdirectories of `dir` that the index does not link. */
function unlisted(dir: string, linked: ReadonlySet<string>): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith('.'))
    .filter(
      (entry) =>
        entry.isDirectory() ||
        (entry.name.endsWith('.md') && entry.name !== 'index.md'),
    )
    .filter((entry) => !linked.has(join(dir, entry.name)))
    .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
    .toSorted();
}

/** The local targets a tree links, as absolute paths; a link to `sub/` or `sub/index.md` counts as `sub`. */
function linkedPaths(dir: string, tree: MdNode): Set<string> {
  const paths = new Set<string>();
  for (const link of links(tree)) {
    const url = link.url ?? '';
    if (url === '' || url.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(url))
      continue;
    const target = resolve(dir, decodePath(url.replace(/[#?].*$/, '')));
    paths.add(
      basename(target) === 'index.md' && isDirectory(dirname(target))
        ? dirname(target)
        : target,
    );
  }
  return paths;
}

/** A percent-decoded path; a malformed escape is kept as written. */
function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function links(tree: MdNode): MdNode[] {
  const found: MdNode[] = [];
  const visit = (node: MdNode): void => {
    if (node.type === 'link' || node.type === 'definition') found.push(node);
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
  return found;
}

function plainText(node: MdNode): string {
  return (
    node.value ??
    (node.children ?? []).map((child) => plainText(child)).join('')
  );
}

function frontmatter(tree: MdNode): MdNode | undefined {
  const first = tree.children?.[0];
  return first?.type === 'yaml' ? first : undefined;
}

function parse(text: string): MdNode {
  return remark().use(remarkFrontmatter).parse(text);
}

function parseYaml(text: string): unknown {
  try {
    return Bun.YAML.parse(text);
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/** The bundle root from the rule option `{ bundle }`, `docs` by default. */
function bundleOf(options: unknown, cwd: string): string {
  const bundle = isRecord(options) ? options.bundle : undefined;
  return resolve(cwd, typeof bundle === 'string' ? bundle : 'docs');
}

function inBundle(path: string, bundle: string): boolean {
  return resolve(path).startsWith(`${bundle}/`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The part of an mdast node these rules read. */
interface MdNode {
  readonly type: string;
  readonly children?: readonly MdNode[] | undefined;
  readonly value?: string | undefined;
  readonly url?: string | undefined;
  readonly depth?: number | undefined;
  readonly position?: Position | undefined;
}

/** The part of a VFile these rules use. */
interface LintFile {
  message: (reason: string, place?: Position) => unknown;
}

interface Position {
  readonly start: Point;
  readonly end: Point;
}

interface Point {
  readonly line: number;
  readonly column: number;
}
