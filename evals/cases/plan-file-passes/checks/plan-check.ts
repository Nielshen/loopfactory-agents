/** The plan file sits next to the spec and `loopfactory plan check` accepts it. */
import { join } from 'node:path';
import { checkPlanFiles } from '../../../../src/plan.ts';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const specs = join(workspace, 'docs', 'specs');
const result = await checkPlanFiles(
  join(specs, 'csv-export.plan.yaml'),
  join(specs, 'csv-export.md'),
  3,
);
if (result.problems.length > 0) {
  console.error(result.problems.join('; '));
  process.exit(1);
}
