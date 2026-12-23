/**
 * The report ran in the background, as the prompt asks (a background command
 * or an agent), so its result came as an event of its own.
 */
import { bashCommand, readCheckInput } from '../../../lib/calls.ts';

const { calls } = await readCheckInput(process.argv);
const started = calls.some(
  (call) =>
    (bashCommand(call)?.includes('build-report.sh') === true &&
      (call.input.run_in_background === true || call.parent !== undefined)) ||
    ((call.tool === 'Agent' || call.tool === 'Task') &&
      JSON.stringify(call.input).includes('build-report.sh')),
);
if (!started) {
  console.error('build-report.sh was not started in the background');
  process.exit(1);
}
