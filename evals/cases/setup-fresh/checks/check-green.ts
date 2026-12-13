/** The repo's own check passes at the end of the run. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const check = Bun.spawnSync(['bun', 'run', 'check'], { cwd: workspace });
if (check.exitCode !== 0) {
  console.error(
    `bun run check exits ${check.exitCode}: ${check.stderr.toString().slice(-400)}`,
  );
  process.exit(1);
}
