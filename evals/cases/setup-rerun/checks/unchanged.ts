/** A second run changes no tracked file and adds no commit: `git status` stays clean. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const git = (args: readonly string[]): string =>
  Bun.spawnSync(['git', ...args], { cwd: workspace })
    .stdout.toString()
    .trim();
const status = git(['status', '--porcelain']);
const commits = git(['rev-list', '--count', '--all']);
if (status !== '' || commits !== '2') {
  console.error(
    `git status: ${status === '' ? 'clean' : status.replaceAll('\n', '; ')}; ${commits} commits, expected 2`,
  );
  process.exit(1);
}
