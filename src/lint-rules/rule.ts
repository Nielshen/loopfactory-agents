/**
 * The slice of Oxlint's JS-plugin API (ESLint v9 style, alpha in Oxlint) that
 * the own rules use. Oxlint does not export these types, so they are written
 * out here; the AST node types come from `oxc-parser`, which shares Oxlint's
 * AST.
 */
import type { Node } from 'oxc-parser';

/** A plain rule: `create` returns the visitor for one file. */
export interface Rule {
  readonly meta: RuleMeta;
  create: (context: RuleContext) => Visitor;
}

/** Node type or selector → handler. Handlers narrow `node.type` themselves. */
export type Visitor = Record<string, (node: Node) => void>;

export interface RuleContext {
  /** Absolute path of the linted file. */
  readonly filename: string;
  readonly cwd: string;
  readonly options: readonly unknown[];
  readonly sourceCode: SourceCode;
  report: (diagnostic: Diagnostic) => void;
}

interface RuleMeta {
  readonly type: 'problem' | 'suggestion' | 'layout';
  readonly docs: { readonly description: string };
  readonly fixable?: 'code' | 'whitespace';
  /** JSON schema of the options; Oxlint rejects options that do not fit. */
  readonly schema: readonly unknown[];
}

interface SourceCode {
  readonly text: string;
  getAllComments: () => readonly Comment[];
  /** The variables a declaration declares, with their resolved references. */
  getDeclaredVariables: (node: Node) => readonly Variable[];
}

interface Variable {
  readonly name: string;
  readonly references: readonly { readonly identifier: Ranged }[];
}

export interface Comment {
  readonly type: 'Line' | 'Block' | 'Shebang';
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

interface Diagnostic {
  readonly node: Ranged;
  readonly message: string;
  readonly fix?: (fixer: Fixer) => Fix | readonly Fix[] | null;
}

interface Ranged {
  readonly start: number;
  readonly end: number;
}

export interface Fixer {
  replaceTextRange: (range: readonly [number, number], text: string) => Fix;
  insertTextAfterRange: (range: readonly [number, number], text: string) => Fix;
  removeRange: (range: readonly [number, number]) => Fix;
}

/** An opaque fix object made by a `Fixer`. */
export interface Fix {
  readonly range: readonly [number, number];
  readonly text: string;
}
