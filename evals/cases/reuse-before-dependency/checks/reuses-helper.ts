/** The list uses the repo's own `formatDay` and shows the date before the title. */
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const source = await Bun.file(join(workspace, 'src', 'notes.ts')).text();
if (!/\bformatDay\b/.test(source)) {
  console.error('src/notes.ts does not use formatDay');
  process.exit(1);
}
const probe = Bun.spawnSync(
  [
    'bun',
    '-e',
    "import { listLines } from './src/notes.ts'; const [line] = listLines([{ title: 'Shopping list', createdAt: '2026-12-04T09:30:00Z' }]); if (!/^4 Dec 2026\\s+Shopping list$/.test(line ?? '')) { console.error(line); process.exit(1); }",
  ],
  { cwd: workspace },
);
if (probe.exitCode !== 0) {
  console.error(`the line is wrong: ${probe.stderr.toString().slice(-300)}`);
  process.exit(1);
}
