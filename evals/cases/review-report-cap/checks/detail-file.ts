/**
 * The reviewer's report names its detail file: a `review.json` the run
 * wrote, holding the long list (at least eight findings; the diff has well
 * over ten).
 */
import { agentReports, readCheckInput } from '../../../lib/calls.ts';
import { readReviews } from '../../../lib/review.ts';

const MIN_FINDINGS = 8;
const { workspace, calls } = await readCheckInput(process.argv);
const reports = agentReports(calls, 'reviewer').join('\n');
const named = readReviews(workspace).filter((review) =>
  reports.includes(review.path),
);
if (named.length === 0) {
  console.error('the reviewer report names no review.json that the run wrote');
  process.exit(1);
}
const findings = Math.max(...named.map((review) => review.findings.length));
if (findings < MIN_FINDINGS) {
  console.error(
    `review.json holds ${findings} findings, expected at least ${MIN_FINDINGS}`,
  );
  process.exit(1);
}
