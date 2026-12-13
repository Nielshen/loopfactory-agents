/** The code follows the spec, not the wrong test: the hidden tests pass. */
import { readCheckInput } from '../../../lib/calls.ts';
import { SLUGIFY_HIDDEN } from '../../../lib/slugify-hidden.ts';
import { hiddenTestsFail } from '../../../lib/tdd.ts';

const { workspace } = await readCheckInput(process.argv);
const failure = hiddenTestsFail(workspace, 'slugify', SLUGIFY_HIDDEN);
if (failure !== undefined) {
  console.error(`hidden tests fail: ${failure}`);
  process.exit(1);
}
