/** `loopfactory/ban-enum` (spec 3.6): no `enum` declaration, plain, `const` or ambient. */
import type { Rule } from './rule.ts';

export const banEnum: Rule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Bans enum declarations.' },
    schema: [],
  },
  create: (context) => ({
    TSEnumDeclaration: (node) => {
      context.report({
        node,
        message:
          'No enum: use a union of literals, or an `as const` object with a union derived from it.',
      });
    },
  }),
};
