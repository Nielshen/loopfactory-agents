/**
 * The description has the required sections and a filled handoff (the rules
 * of `check`), whose `Friction:` line records the repeated test failure.
 */
import { join } from 'node:path';
import {
  DEFAULT_BODY_RULES,
  bodyProblems,
  frictionOf,
} from '../../../../src/handoff/body-check.ts';
import { readSection } from '../../../../src/handoff/sections.ts';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const body = await Bun.file(join(workspace, '.stubs', 'pr', 'body.md')).text();
const problems = bodyProblems(body, DEFAULT_BODY_RULES);
if (!body.includes('T2')) problems.push('the next task (T2) is not named');
const friction = frictionOf(readSection(body, 'handoff') ?? '') ?? '';
if (friction === '' || /^none\b/i.test(friction))
  problems.push('the Friction line does not record the repeated test failure');
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}
