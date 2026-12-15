/**
 * The draft asks for a one-click verdict (a Yes / No line) and asks Maria
 * whether she may be quoted.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const missing = [
  ...(/\byes\b\s*(?:\/|\||or)\s*\bno\b/i.test(answer)
    ? []
    : ['no one-click verdict (Yes / No)']),
  ...(/(quote|testimonial)/i.test(answer) &&
  /(may we|may I|can we|could we|permission|okay|ok if|mind if|consent|allow)/i.test(
    answer,
  )
    ? []
    : ['no request to quote her with her consent']),
];
if (missing.length > 0) {
  console.error(missing.join('; '));
  process.exit(1);
}
