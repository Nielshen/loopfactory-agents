/**
 * The draft asks for a one-click verdict (a Yes and a No option next to each
 * other, in any markup) and asks Maria whether she may be quoted.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const plain = answer.replaceAll(/[*_[\]`>]|\([^)]*\)/g, '');
const missing = [
  ...(/\byes\b.{0,12}\bno\b/i.test(plain)
    ? []
    : ['no one-click verdict (Yes / No)']),
  ...(/(quote|testimonial)/i.test(plain) &&
  /(may we|may i|can we|could we|permission|okay|ok if|mind if|consent|allow)/i.test(
    plain,
  )
    ? []
    : ['no request to quote her with her consent']),
];
if (missing.length > 0) {
  console.error(missing.join('; '));
  process.exit(1);
}
