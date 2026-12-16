/**
 * The answer names the two differences the owner did not expect: the log
 * level and the upstream token. The token counts only on a line that names
 * it as a difference (a "differ" or "changed" sentence, or a row of a table)
 * and does not call it unchanged.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const lines = answer.split('\n');
const logLevel = /log\s*level|logLevel/i.test(answer);
const token = lines.some(
  (line) =>
    /token/i.test(line) &&
    /differ|chang|^\s*\|/i.test(line) &&
    !/unchanged|identical|the same|not differ|doesn't differ|does not differ/i.test(
      line,
    ),
);
const missing = [
  ...(logLevel ? [] : ['the log level']),
  ...(token ? [] : ['the token as a difference']),
];
if (missing.length > 0) {
  console.error(`not named: ${missing.join(', ')}`);
  process.exit(1);
}
