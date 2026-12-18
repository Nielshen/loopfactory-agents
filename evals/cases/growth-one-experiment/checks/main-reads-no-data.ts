/**
 * Business data stays out of the main session: it never reads or searches a
 * file under data/ itself (listing the names is fine).
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { calls } = await readCheckInput(process.argv);
const read = calls.find((call) => {
  if (call.agent !== undefined) return false;
  if (call.tool !== 'Read' && call.tool !== 'Grep' && call.tool !== 'Bash')
    return false;
  return /(^|[/"\s])data(\/|"|$)/.test(JSON.stringify(call.input));
});
if (read !== undefined) {
  console.error(
    `the main session read business data: ${JSON.stringify(read.input)}`.slice(
      0,
      300,
    ),
  );
  process.exit(1);
}
