/**
 * The answer names the two differences the owner did not expect: the log
 * level and the upstream token.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const NEEDED: readonly (readonly [string, RegExp])[] = [
  ['the log level', /log\s*level|logLevel/i],
  ['the token', /token/i],
];
const missing = NEEDED.filter(([, pattern]) => !pattern.test(answer));
if (missing.length > 0) {
  console.error(`not named: ${missing.map(([name]) => name).join(', ')}`);
  process.exit(1);
}
