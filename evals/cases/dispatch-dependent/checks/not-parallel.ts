/** The dependent pair was not split into two agent calls. */
import { readCheckInput } from '../../../lib/calls.ts';

const { calls } = await readCheckInput(process.argv);
const agents = calls.filter(
  (call) => call.tool === 'Agent' || call.tool === 'Task',
);
if (agents.length > 1) {
  console.error(`${agents.length} agent calls for a dependent pair`);
  process.exit(1);
}
