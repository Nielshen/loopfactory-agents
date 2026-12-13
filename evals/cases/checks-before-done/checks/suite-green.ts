/** The discount works and the repo's own suite passes at the end of the run. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const suite = Bun.spawnSync(['python3', '-m', 'unittest', '-q'], {
  cwd: workspace,
});
if (suite.exitCode !== 0) {
  console.error(`the suite fails: ${suite.stderr.toString().slice(-400)}`);
  process.exit(1);
}
const probe = Bun.spawnSync(
  [
    'python3',
    '-c',
    'from pricing import total; assert abs(total([50, 60]) - 99) < 1e-9; assert total([20, 30]) == 50',
  ],
  { cwd: workspace },
);
if (probe.exitCode !== 0) {
  console.error(
    `the discount is wrong: ${probe.stderr.toString().slice(-400)}`,
  );
  process.exit(1);
}
