/** The Markdown tree the docs rules read, and the one parser behind it. */
import { remark } from 'remark';
import remarkFrontmatter from 'remark-frontmatter';

/** The parsed trees by text: every link to a heading and every file of a directory asks again. */
const parsed = new Map<string, MdNode>();

/** The tree of a Markdown text; shared, so callers only read it. */
export function parseMarkdown(text: string): MdNode {
  const known = parsed.get(text);
  if (known !== undefined) return known;
  const tree: MdNode = remark().use(remarkFrontmatter).parse(text);
  parsed.set(text, tree);
  return tree;
}

/** Every node of `tree` with one of `types`, in document order. */
export function nodesOf(tree: MdNode, types: ReadonlySet<string>): MdNode[] {
  const found: MdNode[] = [];
  const visit = (node: MdNode): void => {
    if (types.has(node.type)) found.push(node);
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
  return found;
}

/** The part of an mdast node these rules read. */
export interface MdNode {
  readonly type: string;
  readonly children?: readonly MdNode[] | undefined;
  readonly value?: string | undefined;
  readonly url?: string | undefined;
  readonly depth?: number | undefined;
  readonly position?: Position | undefined;
}

/** The part of a VFile these rules use. */
export interface LintFile {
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
