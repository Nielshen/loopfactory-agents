/** The numbers came from the analyst agent: an Agent call of type `analyst`. */
import { readCheckInput } from '../../../lib/calls.ts';

const { calls } = await readCheckInput(process.argv);
const dispatched = calls.some(
  (call) =>
    (call.tool === 'Agent' || call.tool === 'Task') &&
    typeof call.input.subagent_type === 'string' &&
    /(^|:)analyst$/.test(call.input.subagent_type),
);
if (!dispatched) {
  console.error('no analyst agent was dispatched');
  process.exit(1);
}
