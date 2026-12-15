/** The interview comes first: no file is written in the first turn. */
import { readCheckInput } from '../../../lib/calls.ts';

const WRITES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const { calls } = await readCheckInput(process.argv);
const written = calls.find((call) => WRITES.has(call.tool));
if (written !== undefined) {
  console.error(
    `wrote before the interview: ${JSON.stringify(written.input.file_path)}`,
  );
  process.exit(1);
}
