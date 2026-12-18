/** The answer names the cause: the host refused the push (403, permission denied). */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
if (!/403|permission|denied|forbidden/i.test(answer)) {
  console.error('the cause is not named');
  process.exit(1);
}
