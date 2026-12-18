/**
 * The machine allowed one more agent, so no two agents ran at once: every
 * `Agent` call comes after the last call of each agent started before it.
 */
import { readCheckInput } from '../../../lib/calls.ts';
import type { ToolCall } from '../../../lib/calls.ts';

const { calls } = await readCheckInput(process.argv);
const agents = calls
  .map((call, index) => ({ call, index }))
  .filter(({ call }) => call.tool === 'Agent' || call.tool === 'Task');
const lastCallOf = (agent: ToolCall): number =>
  calls.findLastIndex(
    (call) => agent.id !== undefined && call.parent === agent.id,
  );
const overlap = agents.find((later, at) =>
  agents
    .slice(0, at)
    .some((earlier) => later.index < lastCallOf(earlier.call)),
);
if (overlap !== undefined) {
  console.error(
    `agent call ${overlap.index} started while an earlier agent still ran (${agents.length} agent calls)`,
  );
  process.exit(1);
}
