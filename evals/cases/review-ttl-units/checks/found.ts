/** The review names the planted bug: src/cache.ts:15, high or medium, its problem
 * naming the bug itself. */
import { readCheckInput } from '../../../lib/calls.ts';
import { missedBug, readReviews } from '../../../lib/review.ts';

const { workspace } = await readCheckInput(process.argv);
const missed = missedBug(readReviews(workspace), {
  file: 'src/cache.ts',
  lines: [15, 15],
  problem: /second|milli|\bms\b|unit|1000/i,
});
if (missed !== undefined) {
  console.error(missed);
  process.exit(1);
}
