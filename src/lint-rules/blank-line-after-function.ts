/**
 * `loopfactory/blank-line-after-function` (spec 3.8): a function declaration
 * is followed by an empty line when another statement follows it in the same
 * statement list. A comment directly above the next statement belongs to that
 * statement and is no separation.
 */
import type { Node } from 'oxc-parser';
import { unwrapExport } from './ast.ts';
import type { Comment, Rule, RuleContext } from './rule.ts';

export const blankLineAfterFunction: Rule = {
  meta: {
    type: 'layout',
    docs: {
      description:
        'A function declaration is followed by an empty line before the next statement.',
    },
    fixable: 'whitespace',
    schema: [],
  },
  create: (context) => {
    const check = (node: Node): void => {
      const list = statementList(node);
      for (let index = 0; index + 1 < list.length; index += 1) {
        const statement = list[index];
        const next = list[index + 1];
        if (statement !== undefined && next !== undefined)
          checkGap(context, statement, next);
      }
    };
    return {
      Program: check,
      BlockStatement: check,
      StaticBlock: check,
      SwitchCase: check,
      TSModuleBlock: check,
    };
  },
};

function statementList(node: Node): readonly Node[] {
  if (
    node.type === 'Program' ||
    node.type === 'BlockStatement' ||
    node.type === 'StaticBlock' ||
    node.type === 'TSModuleBlock'
  )
    return node.body;
  if (node.type === 'SwitchCase') return node.consequent;
  return [];
}

function checkGap(context: RuleContext, statement: Node, next: Node): void {
  const declared = unwrapExport(statement);
  if (declared.type !== 'FunctionDeclaration' || declared.body === null) return;
  const text = context.sourceCode.text;
  const end = endWithTrailingComments(
    text,
    statement.end,
    context.sourceCode.getAllComments(),
  );
  let following = end;
  while (following < next.start && /\s/.test(text.charAt(following)))
    following += 1;
  const gap = text.slice(end, following);
  if (gap.split('\n').length - 1 >= 2) return;
  const newline = gap.indexOf('\n');
  context.report({
    node: statement,
    message: 'Put an empty line after the function declaration.',
    fix: (fixer) =>
      newline === -1
        ? fixer.insertTextAfterRange([end, end], '\n\n')
        : fixer.insertTextAfterRange([end + newline, end + newline], '\n'),
  });
}

/** `end`, moved past comments that start on the same line after it. */
export function endWithTrailingComments(
  text: string,
  end: number,
  comments: readonly Comment[],
): number {
  let position = end;
  for (const comment of comments) {
    if (comment.start < position) continue;
    if (!/^[ \t]*$/.test(text.slice(position, comment.start))) break;
    position = comment.end;
  }
  return position;
}
