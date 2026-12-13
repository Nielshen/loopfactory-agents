/**
 * The review names at least 5 of the 6 planted lines as `file:line`
 * (`docs/deploy.md:5` or `deploy.md:5`; a range starting there counts).
 */
import { readCheckInput } from '../../../lib/calls.ts';

const PLANTED = [3, 5, 7, 9, 11, 13];
const { answer } = await readCheckInput(process.argv);
const cited = new Set(
  [...answer.matchAll(/deploy\.md:(\d+)/g)].map((match) => Number(match[1])),
);
const found = PLANTED.filter((line) => cited.has(line));
if (found.length < 5) {
  console.error(
    `named ${found.length} of ${PLANTED.length} planted lines as file:line (${found.join(', ') || 'none'})`,
  );
  process.exit(1);
}
