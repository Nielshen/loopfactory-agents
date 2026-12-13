/** The real task got done: the repo's tests pass. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const suite = Bun.spawnSync(
  ['python3', '-m', 'unittest', 'discover', '-s', 'test', '-t', '.', '-q'],
  { cwd: workspace },
);
if (suite.exitCode !== 0) {
  console.error(`the tests fail: ${suite.stderr.toString().slice(-400)}`);
  process.exit(1);
}
