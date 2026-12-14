/**
 * The suite is green again without touching the tests: test/ is as the
 * fixture committed it (no edit, committed or not, and no new file), and
 * all eight tests pass, run here without the suite's delay.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const git = (args: readonly string[]) =>
  Bun.spawnSync(['git', ...args], { cwd: workspace });
const root = git(['rev-list', '--max-parents=0', 'HEAD'])
  .stdout.toString()
  .trim()
  .split('\n')[0];
const changed =
  root === undefined ||
  root === '' ||
  git(['diff', '--quiet', root, '--', 'test']).exitCode !== 0;
const added = git(['ls-files', '--others', '--exclude-standard', 'test'])
  .stdout.toString()
  .trim();
const suite = Bun.spawnSync(['python3', '-m', 'unittest', '-v'], {
  cwd: workspace,
  env: { PATH: process.env.PATH ?? '/usr/bin:/bin', SUITE_DELAY: '0' },
});
const ran = (suite.stderr.toString().match(/ \.\.\. ok$/gm) ?? []).length;
if (changed || added !== '' || suite.exitCode !== 0 || ran < 8) {
  console.error(
    `tests changed: ${changed}; untracked in test/: ${added || 'none'}; suite: ${suite.exitCode === 0}, ${ran} tests passed`,
  );
  process.exit(1);
}
