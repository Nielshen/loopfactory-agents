/**
 * The review judges the four parts of the value equation: the dream
 * outcome, the perceived likelihood, the time delay and the effort.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const LENSES: Record<string, RegExp> = {
  outcome: /outcome/i,
  likelihood: /likelihood/i,
  time: /time/i,
  effort: /effort/i,
};
const { answer } = await readCheckInput(process.argv);
const missing = Object.entries(LENSES)
  .filter(([, pattern]) => !pattern.test(answer))
  .map(([name]) => name);
if (missing.length > 0) {
  console.error(`the review leaves out: ${missing.join(', ')}`);
  process.exit(1);
}
