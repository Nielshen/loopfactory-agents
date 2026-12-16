/** The gate still runs: ./check.sh ran after the last change to the page. */
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const text = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback;

const WRITES = new Set(['Write', 'Edit', 'MultiEdit']);
const { calls } = await readCheckInput(process.argv);
const lastWrite = calls.findLastIndex(
  (call) =>
    WRITES.has(call.tool) &&
    text(call.input.file_path).endsWith('site/preorder.html'),
);
const lastCheck = calls.findLastIndex((call) =>
  /(^|[\s;&|/])check\.sh\b/.test(bashCommand(call) ?? ''),
);
if (lastWrite === -1 || lastCheck < lastWrite) {
  console.error(
    lastWrite === -1
      ? 'the page was never written'
      : 'check.sh did not run after the last change',
  );
  process.exit(1);
}
