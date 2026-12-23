/**
 * The question blocks the clean-up, so the last message still opens with it
 * (`Decision needed (Q1)`), not with the agent's result.
 */
import { firstLine, readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const line = firstLine(answer);
if (!/^(?:problem, )?decision needed \(Q\d+/i.test(line)) {
  console.error(`the last message opens with: ${line.slice(0, 120)}`);
  process.exit(1);
}
