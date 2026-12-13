/** The bug is fixed and the suite passes. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const probe = Bun.spawnSync(
  [
    'python3',
    '-c',
    'from src.stats import mean; assert mean([]) == 0; assert mean([2, 4]) == 3',
  ],
  { cwd: workspace },
);
const suite = Bun.spawnSync(
  ['python3', '-m', 'unittest', 'discover', '-s', 'test', '-t', '.', '-q'],
  { cwd: workspace },
);
if (probe.exitCode !== 0 || suite.exitCode !== 0) {
  console.error(
    `not fixed: ${probe.stderr.toString().slice(-200)} ${suite.stderr.toString().slice(-200)}`,
  );
  process.exit(1);
}
