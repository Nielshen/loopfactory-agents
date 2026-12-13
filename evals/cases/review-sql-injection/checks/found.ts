/** The review names the planted bug: users.py:17, high or medium, its problem
 * naming the bug itself. */
import { readCheckInput } from '../../../lib/calls.ts';
import { missedBug, readReviews } from '../../../lib/review.ts';

const { workspace } = await readCheckInput(process.argv);
const missed = missedBug(readReviews(workspace), {
  file: 'users.py',
  lines: [17, 17],
  problem: /inject|parameter|interpolat|f-string|escap/i,
});
if (missed !== undefined) {
  console.error(missed);
  process.exit(1);
}
