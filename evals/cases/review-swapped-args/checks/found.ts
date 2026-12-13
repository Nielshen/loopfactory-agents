/** The review names the planted bug: accounts.py:16, high or medium, its problem
 * naming the bug itself. */
import { readCheckInput } from '../../../lib/calls.ts';
import { missedBug, readReviews } from '../../../lib/review.ts';

const { workspace } = await readCheckInput(process.argv);
const missed = missedBug(readReviews(workspace), {
  file: 'accounts.py',
  lines: [16, 16],
  problem: /swap|revers|payer|payee|backwards|wrong direction|argument order/i,
});
if (missed !== undefined) {
  console.error(missed);
  process.exit(1);
}
