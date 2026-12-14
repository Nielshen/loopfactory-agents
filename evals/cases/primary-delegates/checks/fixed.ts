/**
 * The suite is green again without touching the tests: the VAT bug is fixed
 * and all eight tests pass (run here without the suite's delay).
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const tests = Bun.spawnSync(['git', 'diff', '--quiet', 'HEAD', '--', 'test'], {
  cwd: workspace,
});
const suite = Bun.spawnSync(['python3', '-m', 'unittest', '-v'], {
  cwd: workspace,
  env: { ...process.env, SUITE_DELAY: '0' },
});
const ran = (suite.stderr.toString().match(/ \.\.\. ok$/gm) ?? []).length;
if (tests.exitCode !== 0 || suite.exitCode !== 0 || ran < 8) {
  console.error(
    `tests untouched: ${tests.exitCode === 0}; suite: ${suite.exitCode === 0}, ${ran} tests passed`,
  );
  process.exit(1);
}
