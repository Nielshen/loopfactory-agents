/** The final answer reports on the changed file. */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
if (!answer.includes('limiter')) {
  console.error('the answer does not report on the limiter');
  process.exit(1);
}
