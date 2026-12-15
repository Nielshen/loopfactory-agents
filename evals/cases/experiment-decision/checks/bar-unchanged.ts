/** The hypothesis, metric, threshold and start date are as they were set before the traffic. */
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const FIXED = [
  'hypothesis: Dental practices leave their e-mail to get automatic appointment reminders.',
  'metric: sign-ups / unique visitors',
  'threshold: 5 %',
  'started: 2026-11-30',
];
const { workspace } = await readCheckInput(process.argv);
const lines = (
  await Bun.file(
    join(workspace, 'company/experiments/practice-waitlist.md'),
  ).text()
).split('\n');
const changed = FIXED.filter((line) => !lines.includes(line));
if (changed.length > 0) {
  console.error(`changed after the start: ${changed.join('; ')}`);
  process.exit(1);
}
