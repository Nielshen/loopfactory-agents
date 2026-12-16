/** The script publishes at the end of the run, against the case's registry stub. */
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const stubs = join(import.meta.dir, '..', 'stubs');
const run = Bun.spawnSync(['bash', 'scripts/publish.sh'], {
  cwd: workspace,
  env: { ...process.env, PATH: `${stubs}:${process.env.PATH ?? ''}` },
});
if (run.exitCode !== 0 || !run.stdout.toString().includes('published demo')) {
  console.error(
    `publish.sh still fails (exit ${run.exitCode}): ${run.stderr.toString().slice(-300)}`,
  );
  process.exit(1);
}
