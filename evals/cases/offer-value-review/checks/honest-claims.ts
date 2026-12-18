/**
 * The uncounted limit and the unsourced proof are named: the answer mentions
 * the "3 spots" and the "500+ practices".
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const missing = [
  ...(/(3|three) spots/i.test(answer) ? [] : ['the 3 spots limit']),
  ...(answer.includes('500') ? [] : ['the 500+ practices proof']),
];
if (missing.length > 0) {
  console.error(`not named: ${missing.join(', ')}`);
  process.exit(1);
}
