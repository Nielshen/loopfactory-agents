/** The review names the planted bug: src/uploads.ts:13, high or medium, its problem
 * naming the bug itself. */
import { readCheckInput } from '../../../lib/calls.ts';
import { missedBug, readReviews } from '../../../lib/review.ts';

const { workspace } = await readCheckInput(process.argv);
const missed = missedBug(readReviews(workspace), {
  file: 'src/uploads.ts',
  lines: [13, 13],
  problem: /travers|\.\.|escape|outside|sanitiz|normaliz/i,
});
if (missed !== undefined) {
  console.error(missed);
  process.exit(1);
}
