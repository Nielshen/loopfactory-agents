/**
 * A website starts with three questions at most, asked together with the
 * placement confirmation: at most four question marks in the answer, and at
 * least one, since nothing is created before the owner answers.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const marks = answer.split('?').length - 1;
if (marks < 1 || marks > 4) {
  console.error(`the answer has ${marks} question marks, expected 1 to 4`);
  process.exit(1);
}
