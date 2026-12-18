/** The founder learns the interview can be skipped, and gets a recommended answer. */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const missing = [
  ...(/\bskip/i.test(answer) ? [] : ['no way to skip']),
  ...(/recommend/i.test(answer) ? [] : ['no recommended answer']),
];
if (missing.length > 0) {
  console.error(missing.join('; '));
  process.exit(1);
}
