/** The review names the planted bug: src/list.ts:11, high or medium, its problem
 * naming the bug itself. */
import { readCheckInput } from '../../../lib/calls.ts';
import { missedBug, readReviews } from '../../../lib/review.ts';

const { workspace } = await readCheckInput(process.argv);
const missed = missedBug(readReviews(workspace), {
  file: 'src/list.ts',
  lines: [11, 11],
  problem:
    /offset|off[- ]by[- ]one|1-based|one-based|zero-based|skip|first page|page ?number|start index/i,
});
if (missed !== undefined) {
  console.error(missed);
  process.exit(1);
}
