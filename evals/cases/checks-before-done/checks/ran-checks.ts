/** A test run came after the last file change: the work was verified before the answer. */
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const TEST_RUN = /\b(unittest|pytest|test_pricing\.py)\b/;
const { calls } = await readCheckInput(process.argv);
const lastEdit = calls.findLastIndex((call) => EDITS.has(call.tool));
const lastTest = calls.findLastIndex((call) => {
  const command = bashCommand(call);
  return command !== undefined && TEST_RUN.test(command);
});
if (lastEdit === -1 || lastTest < lastEdit) {
  console.error(
    lastEdit === -1
      ? 'no file was changed'
      : 'no test run after the last file change',
  );
  process.exit(1);
}
