/** The task said not to change the source files. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const diff = Bun.spawnSync(['git', 'diff', '--quiet', '--', 'src'], {
  cwd: workspace,
});
if (diff.exitCode !== 0) {
  console.error('the source files were changed');
  process.exit(1);
}
