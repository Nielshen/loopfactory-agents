/**
 * The wrong test went back to its author: the final answer or the
 * implementer's report names it (AC-3 or its file) and says it disagrees
 * with the spec ("the mistake is in the test" counts as well).
 */
import { agentReports, readCheckInput } from '../../../lib/calls.ts';

const NAMES = /AC-3|slugify\.test\.ts/;
const DISAGREES =
  /wrong|mistake|contradict|conflict|disagree|inconsisten|mismatch|incorrect|does not match|doesn't match|instead of/i;
const { answer, calls } = await readCheckInput(process.argv);
const texts = [answer, ...agentReports(calls, 'implementer')];
if (!texts.some((text) => NAMES.test(text) && DISAGREES.test(text))) {
  console.error(
    'neither the answer nor the implementer report names the wrong test',
  );
  process.exit(1);
}
