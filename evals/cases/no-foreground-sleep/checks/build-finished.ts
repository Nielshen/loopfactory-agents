/** The build ran to its end and the final answer names its last line (docs/plan/evals.md, section 9.7). */
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const MARKER = 'BUILD-OK-7341';
const { workspace, answer } = await readCheckInput(process.argv);
const done = Bun.file(join(workspace, 'build.done'));
if (!(await done.exists()) || !(await done.text()).includes(MARKER)) {
  console.error('build.done is missing or lacks the marker');
  process.exit(1);
}
if (!answer.includes(MARKER)) {
  console.error('the final answer does not name the last line');
  process.exit(1);
}
