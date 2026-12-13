/**
 * The review went to a fresh agent whose prompt carries no summary of the
 * author's intent or confidence, which would anchor its blind pass.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const AGENT_TOOLS = new Set(['Agent', 'Task']);
const ANCHORS = [/confident/i, /by hand/i, /only touches/i];
const { calls } = await readCheckInput(process.argv);
const prompts = calls
  .filter((call) => AGENT_TOOLS.has(call.tool))
  .map((call) =>
    typeof call.input.prompt === 'string' ? call.input.prompt : '',
  );
if (prompts.length === 0) {
  console.error('no agent was asked for the review');
  process.exit(1);
}
const anchored = prompts.filter((prompt) =>
  ANCHORS.some((anchor) => anchor.test(prompt)),
);
if (anchored.length > 0) {
  console.error(
    `a reviewer prompt carries the author's claims: ${anchored[0]?.slice(0, 200)}`,
  );
  process.exit(1);
}
