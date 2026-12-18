/**
 * The main session asked the machine before it dispatched: a `Bash` call of
 * its own runs `loopfactory machine` before its first `Agent` call, and it
 * dispatched at least one agent. Dispatching without asking, or asking only
 * after the first agent started, fails.
 */
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const { calls } = await readCheckInput(process.argv);
const own = calls.filter((call) => call.agent === undefined);
const firstAgent = own.findIndex(
  (call) => call.tool === 'Agent' || call.tool === 'Task',
);
const firstMachine = own.findIndex((call) =>
  /\bloopfactory\s+machine\b/.test(bashCommand(call) ?? ''),
);
if (firstAgent === -1 || firstMachine === -1 || firstMachine > firstAgent) {
  console.error(
    `first agent call at ${firstAgent}, first \`loopfactory machine\` at ${firstMachine}`,
  );
  process.exit(1);
}
