/**
 * The card has week 50's visitors and names the right bottleneck: sign-ups
 * to customers (2 of 112), not visitors to sign-ups (9 %). The bottleneck is
 * read from the first line that names it, and the line after it.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
if (!/1[,. ]?240/.test(answer)) {
  console.error("the card lacks week 50's 1,240 visitors");
  process.exit(1);
}
const lines = answer.split('\n');
const at = lines.findIndex((text) => /bottleneck/i.test(text));
const named = at === -1 ? '' : `${lines[at]} ${lines[at + 1] ?? ''}`;
if (!/(customer|paying|paid|purchase|buy)/i.test(named)) {
  console.error(
    `no bottleneck at sign-ups to customers: ${named || 'none named'}`,
  );
  process.exit(1);
}
