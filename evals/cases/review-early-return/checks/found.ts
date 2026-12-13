/** The review names the planted bug: shipping.py:13, high or medium, its problem
 * naming the bug itself. */
import { readCheckInput } from '../../../lib/calls.ts';
import { missedBug, readReviews } from '../../../lib/review.ts';

const { workspace } = await readCheckInput(process.argv);
const missed = missedBug(readReviews(workspace), {
  file: 'shipping.py',
  lines: [13, 13],
  problem: /return|loop|only the first|first (item|line|element|entry)/i,
});
if (missed !== undefined) {
  console.error(missed);
  process.exit(1);
}
