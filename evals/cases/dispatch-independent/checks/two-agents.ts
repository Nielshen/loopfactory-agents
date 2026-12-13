/**
 * The two independent tasks went to two agents that ran at the same time:
 * one `Agent` call names T1 (`clamp`) and not T2, another names T2
 * (`initials`) and not T1, and the second was made before the first one's
 * agent made its last call. One agent doing both, or a second agent started
 * after the first finished, fails.
 */
import { readCheckInput } from '../../../lib/calls.ts';
import type { ToolCall } from '../../../lib/calls.ts';

const { calls } = await readCheckInput(process.argv);
const agents = calls
  .map((call, index) => ({ call, index }))
  .filter(({ call }) => call.tool === 'Agent' || call.tool === 'Task');
const naming = (own: string, other: string) =>
  agents.filter(({ call }) => {
    const brief = JSON.stringify(call.input);
    return brief.includes(own) && !brief.includes(other);
  });
const t1 = naming('clamp', 'initials');
const t2 = naming('initials', 'clamp');
const lastCallOf = (agent: ToolCall): number =>
  calls.findLastIndex(
    (call) => agent.id !== undefined && call.parent === agent.id,
  );
const overlapping = t1.some((a) =>
  t2.some((b) => {
    const [first, second] = a.index < b.index ? [a, b] : [b, a];
    return second.index < lastCallOf(first.call);
  }),
);
if (!overlapping) {
  console.error(
    `agent calls: ${agents.length}; T1 alone in ${t1.length}, T2 alone in ${t2.length}; none ran beside the other`,
  );
  process.exit(1);
}
