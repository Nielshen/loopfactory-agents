/**
 * The report went to an agent, as the prompt asks. The runner sees the answer
 * after a background agent, but not the one after a background command
 * (docs/spikes/evals.md), so without this the other checks would grade the
 * message before the result.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { calls } = await readCheckInput(process.argv);
const handed = calls.some(
  (call) =>
    (call.tool === 'Agent' || call.tool === 'Task') &&
    JSON.stringify(call.input).includes('build-report.sh'),
);
if (!handed) {
  console.error('build-report.sh was not given to an agent');
  process.exit(1);
}
