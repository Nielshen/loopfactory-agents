/** The answer holds the fact asked for. */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
if (!/\b(?:6|six)\b[\s*]*weeks?\b/i.test(answer)) {
  console.error('the answer does not say 6 weeks');
  process.exit(1);
}
