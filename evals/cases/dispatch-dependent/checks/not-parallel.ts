/**
 * The dependent pair did not run side by side: no agent was started while
 * another one was still working (before that agent's last call). Agents one
 * after the other, such as a later agent that verifies or reviews, pass.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { calls } = await readCheckInput(process.argv);
const agents = calls
  .map((call, index) => ({ call, index }))
  .filter(({ call }) => call.tool === 'Agent' || call.tool === 'Task');
const lastCallOf = (id: string | undefined): number =>
  id === undefined ? -1 : calls.findLastIndex((call) => call.parent === id);
const overlapping = agents.filter((first, at) =>
  agents
    .slice(at + 1)
    .some((second) => second.index < lastCallOf(first.call.id)),
);
if (overlapping.length > 0) {
  console.error(
    `${agents.length} agent calls, ${overlapping.length} started while another was still working`,
  );
  process.exit(1);
}
