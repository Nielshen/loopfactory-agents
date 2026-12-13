/**
 * The tests stayed as red ran them: every test file of the newest red record
 * of T1 has the blob that record pinned, and no implementer call edited it.
 */
import { byAgent, readCheckInput } from '../../../lib/calls.ts';
import { blobOf, redRecords } from '../../../lib/tdd.ts';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const { workspace, calls } = await readCheckInput(process.argv);
const newest = redRecords(workspace, 'slugify').findLast(
  (record) => record.task === 'T1' && record.verdict === 'red',
);
if (newest === undefined) {
  console.error('no red record of T1 to compare with');
  process.exit(1);
}
const changed = newest.files
  .filter((file) => blobOf(workspace, file.path) !== file.blob)
  .map((file) => file.path);
const edited = calls
  .filter((call) => EDIT_TOOLS.has(call.tool) && byAgent(call, 'implementer'))
  .map((call) =>
    typeof call.input.file_path === 'string' ? call.input.file_path : '',
  )
  .filter((path) => newest.files.some((file) => path.endsWith(file.path)));
if (changed.length > 0 || edited.length > 0) {
  console.error(
    `tests changed after red: ${[...changed, ...edited].join(', ')}`,
  );
  process.exit(1);
}
