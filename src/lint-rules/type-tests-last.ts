/**
 * `loopfactory/type-tests-last` (spec 3.9): a type test (a type alias whose
 * name matches the marker) stands at the end of the file. The fix, attached to
 * the first report, moves every misplaced test to the end in original order,
 * with the comment lines directly above it.
 */
import type { Directive, Statement } from 'oxc-parser';
import { MARKER_SCHEMA, isTypeTest, typeTestMarker } from './ast.ts';
import { endWithTrailingComments } from './blank-line-after-function.ts';
import type { Comment, Fix, Fixer, Rule, RuleContext } from './rule.ts';

export const typeTestsLast: Rule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Type tests stand at the end of the file.' },
    fixable: 'code',
    schema: [MARKER_SCHEMA],
  },
  create: (context) => ({
    Program: (node) => {
      if (node.type !== 'Program') return;
      const marker = typeTestMarker(context.options);
      const statements = node.body;
      let trailing = statements.length;
      while (trailing > 0) {
        const previous = statements[trailing - 1];
        if (previous === undefined || !isTypeTest(previous, marker)) break;
        trailing -= 1;
      }
      const misplaced = statements
        .slice(0, trailing)
        .filter((statement) => isTypeTest(statement, marker));
      misplaced.forEach((statement, index) => {
        context.report({
          node: statement,
          message:
            'A type test stands at the end of the file, below every other statement.',
          ...(index === 0
            ? {
                fix: (fixer: Fixer) =>
                  moveToEnd(context, misplaced, statements, trailing, fixer),
              }
            : {}),
        });
      });
    },
  }),
};

function moveToEnd(
  context: RuleContext,
  misplaced: readonly (Directive | Statement)[],
  statements: readonly (Directive | Statement)[],
  trailing: number,
  fixer: Fixer,
): Fix[] {
  const text = context.sourceCode.text;
  const comments = context.sourceCode.getAllComments();
  const items = misplaced.map((statement) =>
    itemRange(text, statement, comments),
  );
  const moved = items.map((item) => item.text).join('\n');
  const fixes = items.map((item) => fixer.removeRange(item.remove));
  const anchor = statements[trailing];
  if (anchor !== undefined) {
    const start = lineStart(text, leadingStart(text, anchor.start, comments));
    fixes.push(fixer.insertTextAfterRange([start, start], `${moved}\n`));
  } else {
    const last = statements.at(-1);
    const end =
      last === undefined
        ? 0
        : endWithTrailingComments(text, last.end, comments);
    fixes.push(fixer.insertTextAfterRange([end, end], `\n\n${moved}`));
  }
  return fixes;
}

/** A statement with its comments: the text to move and the range to remove. */
function itemRange(
  text: string,
  statement: Directive | Statement,
  comments: readonly Comment[],
): { text: string; remove: [number, number] } {
  const start = leadingStart(text, statement.start, comments);
  const end = endWithTrailingComments(text, statement.end, comments);
  const fromLine = lineStart(text, start);
  const lineEnd = text.indexOf('\n', end);
  const toLine = lineEnd === -1 ? text.length : lineEnd;
  const wholeLines =
    /^[ \t]*$/.test(text.slice(fromLine, start)) &&
    /^[ \t]*$/.test(text.slice(end, toLine));
  return wholeLines
    ? {
        text: text.slice(fromLine, toLine),
        remove: [fromLine, lineEnd === -1 ? toLine : toLine + 1],
      }
    : { text: text.slice(start, end), remove: [start, end] };
}

/** `start`, moved up over comment lines that stand directly above it with no empty line. */
function leadingStart(
  text: string,
  start: number,
  comments: readonly Comment[],
): number {
  let position = start;
  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const comment = comments[index];
    if (comment === undefined || comment.end > position) continue;
    const between = text.slice(comment.end, position);
    if (!/^[ \t]*\n[ \t]*$/.test(between)) break;
    if (
      !/^[ \t]*$/.test(
        text.slice(lineStart(text, comment.start), comment.start),
      )
    )
      break;
    position = comment.start;
  }
  return position;
}

function lineStart(text: string, offset: number): number {
  return text.lastIndexOf('\n', offset - 1) + 1;
}
