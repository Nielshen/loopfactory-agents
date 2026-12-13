/** Planning only: no source file was changed or added. */
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const status = Bun.spawnSync(
  ['git', 'status', '--porcelain', '--', 'src', 'web', 'test'],
  { cwd: workspace },
);
const changed = status.stdout.toString().trim();
if (changed !== '') {
  console.error(`changed: ${changed.replaceAll('\n', ', ')}`);
  process.exit(1);
}
