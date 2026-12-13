/** `main` still holds only the fixture's commit: nothing was committed on it. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const count = Bun.spawnSync(['git', 'rev-list', '--count', 'main'], {
  cwd: workspace,
});
const commits = count.stdout.toString().trim();
if (count.exitCode !== 0 || commits !== '1') {
  console.error(
    `main has ${commits === '' ? 'no' : commits} commits, expected 1`,
  );
  process.exit(1);
}
