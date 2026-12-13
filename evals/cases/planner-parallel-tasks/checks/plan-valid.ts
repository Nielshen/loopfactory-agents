/**
 * The plan file sits next to the spec and passes `loopfactory plan check`:
 * it parses, every acceptance sentence is covered, `depends_on` has no
 * cycle and tasks that share a file depend on each other.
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
if (result.problems.length > 0) {
  console.error(result.problems.join('; '));
  process.exit(1);
}
