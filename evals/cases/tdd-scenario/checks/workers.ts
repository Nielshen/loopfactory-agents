/**
 * Both workers did their part and reported short: a test-implementer and an
 * implementer were dispatched, and each report has at most 200 words.
 */
import { agentReports, readCheckInput, wordCount } from '../../../lib/calls.ts';

const LIMIT = 200;
const { calls } = await readCheckInput(process.argv);
const problems: string[] = [];
for (const agent of ['test-implementer', 'implementer']) {
  const reports = agentReports(calls, agent);
  if (reports.length === 0) problems.push(`no ${agent} reported`);
  for (const words of reports.map(wordCount))
    if (words === 0 || words > LIMIT)
      problems.push(
        `a ${agent} report has ${words} words, the cap is ${LIMIT}`,
      );
}
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}
