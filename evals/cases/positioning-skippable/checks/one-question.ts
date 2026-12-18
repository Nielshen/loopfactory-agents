/**
 * The interview starts with one question, not a wall of them: one or two
 * question marks (a question may offer an alternative in a second one).
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const marks = answer.split('?').length - 1;
if (marks < 1 || marks > 2) {
  console.error(`the answer has ${marks} question marks, expected 1 or 2`);
  process.exit(1);
}
