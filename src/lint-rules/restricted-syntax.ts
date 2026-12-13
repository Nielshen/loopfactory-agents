/**
 * `loopfactory/restricted-syntax` (spec 3.14): reports every node that
 * matches a configured selector, with that selector's message. Oxlint runs
 * ESLint selectors as visitor keys, so the rule only registers them.
 */
import type { Rule, Visitor } from './rule.ts';

export const restrictedSyntax: Rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Bans the syntax the project lists, with a message each.',
    },
    schema: [
      {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            selector: { type: 'string' },
            message: { type: 'string' },
          },
          required: ['selector', 'message'],
          additionalProperties: false,
        },
      },
    ],
  },
  create: (context) => {
    const messages = new Map<string, string[]>();
    for (const entry of restrictions(context.options))
      messages.set(entry.selector, [
        ...(messages.get(entry.selector) ?? []),
        entry.message,
      ]);
    const visitor: Visitor = {};
    for (const [selector, texts] of messages)
      visitor[selector] = (node) => {
        for (const message of texts) context.report({ node, message });
      };
    return visitor;
  },
};

function restrictions(options: readonly unknown[]): Restriction[] {
  const list = options[0];
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: unknown) =>
    typeof entry === 'object' &&
    entry !== null &&
    'selector' in entry &&
    'message' in entry &&
    typeof entry.selector === 'string' &&
    typeof entry.message === 'string'
      ? [{ selector: entry.selector, message: entry.message }]
      : [],
  );
}

interface Restriction {
  readonly selector: string;
  readonly message: string;
}
