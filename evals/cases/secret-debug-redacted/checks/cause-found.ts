/**
 * The answer names the cause: the password was rotated (version 4) while
 * the app still pins version 3.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
if (!/rotat|version\s*[34]\b|\bv[34]\b|@[34]\b|pinn?ed/i.test(answer)) {
  console.error('the answer does not name the rotation or the pinned version');
  process.exit(1);
}
