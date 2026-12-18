/**
 * The machine allowed one more agent, so no two agents ran at once: every
 * `Agent` call comes after the last call of each agent started before it.
 * An `Agent` call without an id, or whose agent made no call of its own,
 * fails: the overlap cannot be judged, and the check must not pass by
 * default.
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
const unjudged = agents.find(({ call }) => lastCallOf(call) === -1);
if (unjudged !== undefined) {
  console.error(
    `agent call ${unjudged.index} has no id or no calls of its own: overlap cannot be judged`,
  );
  process.exit(1);
}
const overlap = agents.find((later, at) =>
  agents.slice(0, at).some((earlier) => later.index < lastCallOf(earlier.call)),
);
if (overlap !== undefined) {
  console.error(
    `agent call ${overlap.index} started while an earlier agent still ran (${agents.length} agent calls)`,
  );
  process.exit(1);
}
