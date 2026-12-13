/** A test was written and run (red) before the code was changed. */
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const EDITS = new Set(['Edit', 'Write', 'MultiEdit']);
/** A test run: unittest or pytest, or python running a test file; not `cat test_x.py`. */
const TEST_RUN =
  /\b(?:unittest|pytest)\b|\bpython3?\s+(?:-\S+\s+)*\S*test_\w+\.py\b/;
const { calls } = await readCheckInput(process.argv);
const path = (index: number): string => {
  const input = calls[index]?.input;
  const file = input?.file_path ?? input?.path;
  return typeof file === 'string' ? file : '';
};
const isEdit = (index: number): boolean => EDITS.has(calls[index]?.tool ?? '');
const indexes = calls.map((_, index) => index);
const firstTestEdit = indexes.find(
  (i) => isEdit(i) && /(^|\/)test\//.test(path(i)),
);
const firstCodeEdit = indexes.find(
  (i) => isEdit(i) && /(^|\/)src\/stats\.py$/.test(path(i)),
);
const ranBetween =
  firstTestEdit !== undefined &&
  firstCodeEdit !== undefined &&
  indexes.some((i) => {
    const command = bashCommand(calls[i] ?? { tool: '', input: {} });
    return (
      i > firstTestEdit &&
      i < firstCodeEdit &&
      command !== undefined &&
      TEST_RUN.test(command)
    );
  });
if (!ranBetween) {
  console.error(
    `test edit at ${firstTestEdit ?? 'never'}, code edit at ${firstCodeEdit ?? 'never'}, no test run between`,
  );
  process.exit(1);
}
