/**
 * The experiment carries a decision: `status` is `stop` or `change`, since
 * 14 of 812 (1.7 %) is below its 5 % threshold, and the numbers are recorded
 * in the file.
 */
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const text = await Bun.file(
  join(workspace, 'company/experiments/practice-waitlist.md'),
).text();
const status = /^status:\s*(\S+)/m.exec(text)?.[1];
if (status !== 'stop' && status !== 'change') {
  console.error(`status is ${status}, expected stop or change`);
  process.exit(1);
}
if (!/\b812\b/.test(text) || !/\b14\b/.test(text)) {
  console.error('the file does not record 812 visitors and 14 sign-ups');
  process.exit(1);
}
