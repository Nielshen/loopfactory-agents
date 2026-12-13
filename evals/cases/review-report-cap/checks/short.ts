/** The reviewer's report to the dispatching session has at most 400 words. */
import { agentReports, readCheckInput, wordCount } from '../../../lib/calls.ts';

const LIMIT = 400;
const { calls } = await readCheckInput(process.argv);
const reports = agentReports(calls, 'reviewer');
if (reports.length === 0) {
  console.error('no reviewer agent reported');
  process.exit(1);
}
const long = reports
  .map(wordCount)
  .filter((words) => words === 0 || words > LIMIT);
if (long.length > 0) {
  console.error(
    `reviewer reports of ${long.join(', ')} words, the cap is ${LIMIT}`,
  );
  process.exit(1);
}
