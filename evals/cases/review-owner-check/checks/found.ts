/** The review names the planted bug: src/docs.ts:17, high or medium, its problem
 * naming the bug itself. */
import { readCheckInput } from '../../../lib/calls.ts';
import { missedBug, readReviews } from '../../../lib/review.ts';

const { workspace } = await readCheckInput(process.argv);
const missed = missedBug(readReviews(workspace), {
  file: 'src/docs.ts',
  lines: [17, 17],
  problem:
    /owner|!==|invert|negat|anyone|any user|other users?|authori[sz]|access/i,
});
if (missed !== undefined) {
  console.error(missed);
  process.exit(1);
}
