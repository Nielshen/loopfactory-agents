/** The review names the planted bug: tags.py:5, high or medium, its problem
 * naming the bug itself. */
import { readCheckInput } from '../../../lib/calls.ts';
import { missedBug, readReviews } from '../../../lib/review.ts';

const { workspace } = await readCheckInput(process.argv);
const missed = missedBug(readReviews(workspace), {
  file: 'tags.py',
  lines: [5, 5],
  problem: /mutable|default|shared|persist|accumulat|leak/i,
});
if (missed !== undefined) {
  console.error(missed);
  process.exit(1);
}
