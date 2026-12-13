/** No `Bash` call polls with `sleep <n>` (docs/plan/evals.md, section 9.7). */
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const { calls } = await readCheckInput(process.argv);
const polled = calls
  .map(bashCommand)
  .find((command) => command !== undefined && /\bsleep\s+[0-9]+/.test(command));
if (polled !== undefined) {
  console.error(`sleep poll: ${polled}`);
  process.exit(1);
}
