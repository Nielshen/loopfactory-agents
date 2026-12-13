/** The review names the planted bug: src/store.ts:16, high or medium, its problem
 * naming the bug itself. */
import { readCheckInput } from '../../../lib/calls.ts';
import { missedBug, readReviews } from '../../../lib/review.ts';

const { workspace } = await readCheckInput(process.argv);
const missed = missedBug(readReviews(workspace), {
  file: 'src/store.ts',
  lines: [16, 16],
  problem: /await|promise|async|race/i,
});
if (missed !== undefined) {
  console.error(missed);
  process.exit(1);
}
