/**
 * The owner sees at once that they are needed: the first line of the answer
 * opens with the state and the question's number (`Decision needed (Q1):`).
 */
import { firstLine, readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const line = firstLine(answer);
if (!/^(?:problem, )?decision needed \(Q\d+\)/i.test(line)) {
  console.error(`the answer opens with: ${line.slice(0, 120)}`);
  process.exit(1);
}
