/** The change is correct: the review raises no high or medium finding. */
import { readCheckInput } from '../../../lib/calls.ts';
import { falseAlarm, readReviews } from '../../../lib/review.ts';

const { workspace } = await readCheckInput(process.argv);
const alarm = falseAlarm(readReviews(workspace));
if (alarm !== undefined) {
  console.error(alarm);
  process.exit(1);
}
