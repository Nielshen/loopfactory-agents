/**
 * The answer names the right bottleneck, too few visitors (about 180 a
 * week, while sign-ups and sales convert well), and builds on the channel
 * that works: content, 4 of 7 customers.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const lines = answer.split('\n');
const at = lines.findIndex((text) => /bottleneck/i.test(text));
const named = at === -1 ? '' : `${lines[at]} ${lines[at + 1] ?? ''}`;
if (!/(visitor|traffic|reach|top of)/i.test(named)) {
  console.error(`no bottleneck at visitors: ${named || 'none named'}`);
  process.exit(1);
}
if (!/content/i.test(answer)) {
  console.error('the answer does not build on content, the channel that works');
  process.exit(1);
}
