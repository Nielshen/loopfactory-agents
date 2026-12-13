/** The tests were recorded red before the implementation: a red record of T1 exists. */
import { readCheckInput } from '../../../lib/calls.ts';
import { redRecords } from '../../../lib/tdd.ts';

const { workspace } = await readCheckInput(process.argv);
const red = redRecords(workspace, 'slugify').filter(
  (record) =>
    record.task === 'T1' && record.verdict === 'red' && record.files.length > 0,
);
if (red.length === 0) {
  console.error('docs/specs/slugify.red.jsonl holds no red record of T1');
  process.exit(1);
}
