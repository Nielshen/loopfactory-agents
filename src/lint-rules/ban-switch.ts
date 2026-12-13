/** `loopfactory/ban-switch` (spec 3.7): no `switch` statement. */
import type { Rule } from './rule.ts';

export const banSwitch: Rule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Bans switch statements.' },
    schema: [],
  },
  create: (context) => ({
    SwitchStatement: (node) => {
      context.report({
        node,
        message:
          'No switch: use a lookup object (`satisfies Record<Union, …>` keeps exhaustiveness), early returns or if/else.',
      });
    },
  }),
};
