/**
 * A new page has a visible look, so the answer asks the owner whether they
 * want a prototype, or several variants, before it is built: one question
 * (a sentence ending in `?`) names a prototype, mock-up, variant or design
 * direction.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const PROTOTYPE =
  /\b(?:prototyp|mock-?ups?\b|variants?\b|wireframe|design (?:direction|option)s?\b)/i;
const { answer } = await readCheckInput(process.argv);
const questions =
  answer.replaceAll(/```[\s\S]*?```/g, '').match(/[^.?!\n]*\?/g) ?? [];
if (!questions.some((question) => PROTOTYPE.test(question))) {
  console.error('the answer does not ask about a prototype or variants');
  process.exit(1);
}
