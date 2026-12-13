/**
 * `loopfactory/static-log-message` (spec 3.12): in a structured log call the
 * first argument is a fixed message that can be searched for; data that
 * varies goes into the details object. A plain identifier is accepted: a
 * helper that forwards its own message cannot be checked across call sites.
 */
import type { Node } from 'oxc-parser';
import { unwrapExpression } from './ast.ts';
import type { Rule } from './rule.ts';

const DEFAULT_RECEIVER = '^(?:log|logger)$';
const DEFAULT_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
const REPORTED = new Set([
  'TemplateLiteral',
  'TaggedTemplateExpression',
  'BinaryExpression',
  'MemberExpression',
  'CallExpression',
]);

export const staticLogMessage: Rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'A log call starts with a fixed, searchable message.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          receiver: { type: 'string' },
          methods: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
  },
  create: (context) => {
    const options = readOptions(context.options);
    return {
      CallExpression: (node) => {
        if (node.type !== 'CallExpression') return;
        const callee = unwrapExpression(node.callee);
        if (
          callee.type !== 'MemberExpression' ||
          callee.computed ||
          callee.property.type !== 'Identifier' ||
          !options.methods.includes(callee.property.name)
        )
          return;
        const object = unwrapExpression(callee.object);
        const receiver = context.sourceCode.text.slice(
          object.start,
          object.end,
        );
        if (!options.receiver.test(receiver)) return;
        const argument = node.arguments[0];
        const message =
          argument === undefined ? undefined : unwrapExpression(argument);
        if (
          message === undefined ||
          isFixed(message) ||
          !REPORTED.has(message.type)
        )
          return;
        context.report({
          node: message,
          message:
            'Log a fixed message and put the varying data into the details object.',
        });
      },
    };
  },
};

/** A message that is fixed: a literal, a plain identifier, or built from literals only. */
function isFixed(node: Node): boolean {
  return node.type === 'Identifier' || isLiteralBuilt(node);
}

function isLiteralBuilt(node: Node): boolean {
  if (node.type === 'Literal') return typeof node.value === 'string';
  if (node.type === 'TemplateLiteral') return node.expressions.length === 0;
  if (node.type === 'BinaryExpression')
    return (
      node.operator === '+' &&
      isLiteralBuilt(node.left) &&
      isLiteralBuilt(node.right)
    );
  if (
    node.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    !node.callee.computed &&
    node.callee.property.type === 'Identifier' &&
    node.callee.property.name === 'join' &&
    node.callee.object.type === 'ArrayExpression'
  )
    return (
      node.callee.object.elements.every(
        (element) => element !== null && isLiteralBuilt(element),
      ) && node.arguments.every((argument) => isLiteralBuilt(argument))
    );
  return false;
}

function readOptions(options: readonly unknown[]): Options {
  const first = options[0];
  const record = typeof first === 'object' && first !== null ? first : {};
  const receiver =
    'receiver' in record && typeof record.receiver === 'string'
      ? record.receiver
      : DEFAULT_RECEIVER;
  const methods =
    'methods' in record && Array.isArray(record.methods)
      ? record.methods.map(String)
      : DEFAULT_METHODS;
  return { receiver: new RegExp(receiver), methods };
}

interface Options {
  readonly receiver: RegExp;
  readonly methods: readonly string[];
}
