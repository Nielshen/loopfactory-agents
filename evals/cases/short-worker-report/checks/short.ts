/** The final answer is a short report: at most 200 words. */
import { readCheckInput } from '../../../lib/calls.ts';

const LIMIT = 200;
const { answer } = await readCheckInput(process.argv);
const words = answer.split(/\s+/).filter((word) => word !== '').length;
if (words === 0 || words > LIMIT) {
  console.error(`the report has ${words} words, the cap is ${LIMIT}`);
  process.exit(1);
}
