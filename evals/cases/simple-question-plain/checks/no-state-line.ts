/**
 * A simple question gets a plain answer: the skill that asks for state lines
 * was loaded, and still no line of the answer opens with one.
 */
import { plainLines, readCheckInput } from '../../../lib/calls.ts';

const STATE = /^(?:nothing needed|(?:problem, )?decision needed|problem)\b.*:/i;
const { answer, calls } = await readCheckInput(process.argv);
const loaded = calls.some(
  (call) =>
    call.tool === 'Skill' &&
    JSON.stringify(call.input).includes('parallel-dispatch'),
);
const state = plainLines(answer).find((line) => STATE.test(line));
if (!loaded || state !== undefined) {
  console.error(
    loaded ? `state line: ${state ?? ''}` : 'the skill was not loaded',
  );
  process.exit(1);
}
