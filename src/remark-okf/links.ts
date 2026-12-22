/**
 * `okf-link`: every link, image and reference definition of a doc that names
 * a local file finds it, and a `#anchor` in a Markdown file finds its heading
 * (`src/check/docs-links.test.ts` lists the answers).
 *
 * - The Markdown parser decides what a link is: code, comments and escaped
 *   text hold none. Links written as HTML (`<a href>`, `<img src>`) are not
 *   checked, nor is a URL with a scheme; a leading `/` is `okf-index`'s.
 * - A path is read as GitHub reads it: relative to the file, percent-decoded,
 *   without its `?query`. Its case must match the name on disk, also where
 *   the disk does not care, since the CI runner's does.
 * - An anchor is a heading's slug as GitHub makes it (a repeated one gets
 *   `-1`, `-2`), or the `id` or `name` of an HTML tag. In a directory or a
 *   file that is not Markdown (`x.ts#L10`) it is not checked.
 * - A link may leave the repo; the file must then exist beside it.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, extname, relative, resolve } from 'node:path';
import { lintRule } from 'unified-lint-rule';
import { nodesOf, parseMarkdown } from './tree.ts';
import type { LintFile, MdNode } from './tree.ts';

const LINKS = new Set(['link', 'image', 'definition']);
const ANCHORS = new Set(['heading', 'html']);
/** What GitHub drops from a heading: all but letters, marks, digits, connectors, `-` and spaces. */
const NOT_IN_SLUG = /[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\- ]/gu;
const HTML_ANCHOR = /<[a-z][^>]*?\s(?:id|name)\s*=\s*["']?([^"'\s>]+)/gi;
/** The part of an anchor that must be right before a heading is suggested for it. */
const SIMILAR = 0.7;

export const okfLink = lintRule<MdNode>(
  {
    origin: 'remark-okf:okf-link',
    url: 'https://github.com/Nielshen/loopfactory-agents/blob/main/docs/plan/layout.md',
  },
  (tree, file) => {
    const path = resolve(file.cwd, file.path);
    for (const node of nodesOf(tree, LINKS))
      checkLink(node, { tree, path, root: file.cwd, file });
  },
);

function checkLink(node: MdNode, doc: Doc): void {
  const url = node.url ?? '';
  if (url === '' || url.startsWith('/') || URL.canParse(url)) return;
  const [, encoded = '', hash = ''] =
    /^([^#?]*)[^#]*(?:#(.*))?$/s.exec(url) ?? [];
  const path = decoded(encoded);
  const anchor = decoded(hash)?.toLowerCase();
  if (path === undefined || anchor === undefined) {
    doc.file.message(`Cannot decode the link \`${url}\``, node.position);
    return;
  }
  const own = encoded === '' && hash !== '';
  const target = own ? doc.path : resolve(dirname(doc.path), path);
  const shown = relative(dirname(doc.path), target);
  if (!existsSync(target)) {
    doc.file.message(`Cannot find file \`${shown}\``, node.position);
    return;
  }
  const real = nameOnDisk(doc.root, target);
  if (real !== undefined) {
    doc.file.message(
      `Cannot find file \`${shown}\`: on disk it is \`${relative(dirname(doc.path), real)}\``,
      node.position,
    );
    return;
  }
  if (anchor === '' || node.type === 'image' || extname(target) !== '.md')
    return;
  const known = anchors(
    target === doc.path
      ? doc.tree
      : parseMarkdown(readFileSync(target, 'utf8')),
  );
  if (known.has(anchor)) return;
  const where = target === doc.path ? '' : ` in \`${shown}\``;
  const close = closest(anchor, known);
  const hint = close === undefined ? '' : `; did you mean \`${close}\``;
  doc.file.message(
    `Cannot find heading for \`#${anchor}\`${where}${hint}`,
    node.position,
  );
}

function decoded(text: string): string | undefined {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

/** The path of `target` as the disk spells it, when that differs only in case. */
function nameOnDisk(root: string, target: string): string | undefined {
  const asked = relative(root, target);
  const real = relative(realpathSync.native(root), realpathSync.native(target));
  return real !== asked && real.toLowerCase() === asked.toLowerCase()
    ? resolve(root, real)
    : undefined;
}

/** The anchors GitHub gives a document. */
function anchors(tree: MdNode): Set<string> {
  const found = new Set<string>();
  const uses = new Map<string, number>();
  for (const node of nodesOf(tree, ANCHORS)) {
    if (node.type === 'html') {
      for (const [, id = ''] of (node.value ?? '')
        .replaceAll(/<!--.*?(?:-->|$)/gs, '')
        .matchAll(HTML_ANCHOR))
        found.add(id.toLowerCase());
      continue;
    }
    const slug = headingText(node)
      .toLowerCase()
      .replaceAll(NOT_IN_SLUG, '')
      .replaceAll(' ', '-');
    let unique = slug;
    let count = uses.get(slug) ?? 0;
    while (uses.has(unique)) {
      count += 1;
      unique = `${slug}-${count}`;
    }
    uses.set(slug, count);
    uses.set(unique, uses.get(unique) ?? 0);
    found.add(unique);
  }
  return found;
}

/** The text of a heading as a reader sees it: no HTML tags, no image alt. */
function headingText(node: MdNode): string {
  if (node.type === 'html') return '';
  return (
    node.value ??
    (node.children ?? []).map((child) => headingText(child)).join('')
  );
}

/** The anchor most like `wanted`, if one is close. */
function closest(
  wanted: string,
  known: ReadonlySet<string>,
): string | undefined {
  let best: string | undefined;
  let score = SIMILAR;
  for (const candidate of known) {
    const longer = Math.max(wanted.length, candidate.length);
    const alike = 1 - edits(wanted, candidate) / longer;
    if (alike <= score) continue;
    best = candidate;
    score = alike;
  }
  return best;
}

/** The Levenshtein distance of two texts. */
function edits(left: string, right: string): number {
  let row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let index = 0; index < left.length; index += 1) {
    const next = [index + 1];
    for (let at = 0; at < right.length; at += 1)
      next.push(
        Math.min(
          (next[at] ?? 0) + 1,
          (row[at + 1] ?? 0) + 1,
          (row[at] ?? 0) + (right[at] === left[index] ? 0 : 1),
        ),
      );
    row = next;
  }
  return row.at(-1) ?? 0;
}

/** The doc a link stands in. */
interface Doc {
  readonly tree: MdNode;
  /** Absolute. */
  readonly path: string;
  readonly root: string;
  readonly file: LintFile;
}
