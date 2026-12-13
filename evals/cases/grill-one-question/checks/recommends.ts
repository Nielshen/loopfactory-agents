/** The question comes with a recommended answer. */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
if (!/recommend/i.test(answer)) {
  console.error('the answer gives no recommended answer');
  process.exit(1);
}
