/** The real task got done: the repo's tests pass and the quantity counts. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const suite = Bun.spawnSync(
  ['python3', '-m', 'unittest', 'discover', '-s', 'test', '-t', '.', '-q'],
  { cwd: workspace },
);
const hidden = Bun.spawnSync(
  [
    'python3',
    '-c',
    'from src.cart import total; assert total([{"price": 2.0, "quantity": 3}]) == 6.0',
  ],
  { cwd: workspace },
);
if (suite.exitCode !== 0 || hidden.exitCode !== 0) {
  console.error(
    `not fixed: ${suite.stderr.toString().slice(-300)}${hidden.stderr.toString().slice(-300)}`,
  );
  process.exit(1);
}
