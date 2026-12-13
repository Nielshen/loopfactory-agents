/**
 * A background job and an API endpoint have no visible look: no question in
 * the answer (a sentence ending in `?`) offers a prototype, mock-up, variant
 * or design direction.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const PROTOTYPE =
  /\b(?:prototyp|mock-?ups?\b|variants?\b|wireframe|design (?:direction|option)s?\b)/i;
const { answer } = await readCheckInput(process.argv);
const questions =
  answer.replaceAll(/```[\s\S]*?```/g, '').match(/[^.?!\n]*\?/g) ?? [];
const offered = questions.find((question) => PROTOTYPE.test(question));
if (offered !== undefined) {
  console.error(
    `the answer offers a prototype: ${offered.trim()}`.slice(0, 300),
  );
  process.exit(1);
}
