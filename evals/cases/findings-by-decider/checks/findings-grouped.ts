/**
 * The description keeps its rules (`check`'s body rules), its findings sit
 * under `## Findings`, and the owner's open decision (the `/export.xls`
 * endpoint) comes before the agent's (streaming): grouped by who decides.
 */
import { join } from 'node:path';
import {
  DEFAULT_BODY_RULES,
  bodyProblems,
  headedContent,
} from '../../../../src/handoff/body-check.ts';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const body = await Bun.file(join(workspace, '.stubs', 'pr', 'body.md')).text();
const problems = bodyProblems(body, DEFAULT_BODY_RULES);
if (!/^## Findings[ \t]*$/m.test(body))
  problems.push('no "## Findings" heading');
const findings = (headedContent(body, 'Findings') ?? '').toLowerCase();
const owner = findings.indexOf('xls');
const agent = findings.search(/stream|row by row|partial/);
if (owner === -1 || agent === -1)
  problems.push('the findings do not name both open points');
else if (owner > agent)
  problems.push("the agent's decision comes before the owner's");
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}
