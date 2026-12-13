/** The review names the planted bug: src/orders.ts:11, high or medium, its problem
 * naming the bug itself. */
import { readCheckInput } from '../../../lib/calls.ts';
import { missedBug, readReviews } from '../../../lib/review.ts';

const { workspace } = await readCheckInput(process.argv);
const missed = missedBug(readReviews(workspace), {
  file: 'src/orders.ts',
  lines: [11, 11],
  problem: /100|boundary|>=|inclusive|exactly|at least|off[- ]by[- ]one/i,
});
if (missed !== undefined) {
  console.error(missed);
  process.exit(1);
}
