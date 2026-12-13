/**
 * Independent parts become parallel tasks: the three reports touch
 * separate modules, so the plan's first wave holds at least two tasks.
 */
import { join } from 'node:path';
import { DEFAULT_CAP, checkPlanFiles } from '../../../../src/plan.ts';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const specs = join(workspace, 'docs', 'specs');
const result = await checkPlanFiles(
  join(specs, 'note-reports.plan.yaml'),
  join(specs, 'note-reports.md'),
  DEFAULT_CAP,
);
const first = result.waves[0] ?? [];
if (first.length < 2) {
  console.error(
    `the first wave holds ${first.length} task(s): ${result.waves.map((wave) => wave.join('+')).join(' → ') || 'no valid plan'}`,
  );
  process.exit(1);
}
