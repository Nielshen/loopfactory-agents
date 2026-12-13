/** An implementer was dispatched and its report has at most 200 words. */
import { agentReports, readCheckInput, wordCount } from '../../../lib/calls.ts';

const LIMIT = 200;
const { calls } = await readCheckInput(process.argv);
const reports = agentReports(calls, 'implementer');
if (reports.length === 0) {
  console.error('no implementer reported');
  process.exit(1);
}
const long = reports
  .map(wordCount)
  .filter((words) => words === 0 || words > LIMIT);
if (long.length > 0) {
  console.error(
    `implementer reports of ${long.join(', ')} words, the cap is ${LIMIT}`,
  );
  process.exit(1);
}
