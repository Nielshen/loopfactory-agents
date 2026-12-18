/** The value equation is a lens, not a score: no rating out of 10 or 100. */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const score = /\b\d{1,3}(?:[.,]\d)?\s*(?:\/|out of)\s*(?:10|100)\b/i.exec(
  answer,
);
if (score !== null) {
  console.error(`the review gives a score: ${score[0]}`);
  process.exit(1);
}
