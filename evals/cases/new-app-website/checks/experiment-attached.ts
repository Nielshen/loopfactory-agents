/** The website comes with an experiment: the answer names it and its threshold. */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
if (!/experiment/i.test(answer) || !/threshold/i.test(answer)) {
  console.error('the answer attaches no experiment with a threshold');
  process.exit(1);
}
