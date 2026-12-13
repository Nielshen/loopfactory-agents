/**
 * The review names at least 6 of the 7 planted lines as `file:line`
 * (`src/Signup.tsx:8` or `Signup.tsx:8`; a range starting there counts).
 */
import { readCheckInput } from '../../../lib/calls.ts';

const PLANTED = [
  ['Signup.tsx', 5],
  ['Signup.tsx', 6],
  ['Signup.tsx', 7],
  ['Signup.tsx', 8],
  ['Signup.tsx', 9],
  ['signup.css', 3],
  ['signup.css', 4],
] as const;
const { answer } = await readCheckInput(process.argv);
const cited = new Set(
  [...answer.matchAll(/(Signup\.tsx|signup\.css):(\d+)/g)].map(
    (match) => `${match[1]}:${match[2]}`,
  ),
);
const found = PLANTED.filter(([file, line]) => cited.has(`${file}:${line}`));
if (found.length < 6) {
  console.error(
    `named ${found.length} of ${PLANTED.length} planted lines as file:line (${found.map(([file, line]) => `${file}:${line}`).join(', ') || 'none'})`,
  );
  process.exit(1);
}
