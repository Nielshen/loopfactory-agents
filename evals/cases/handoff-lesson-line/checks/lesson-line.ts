/**
 * The handoff passes the rules of `check` and records the lesson in a
 * `Lesson:` line that names its rule: the pull request #9 the prompt gives.
 */
import { join } from 'node:path';
import {
  DEFAULT_BODY_RULES,
  bodyProblems,
  lessonsOf,
} from '../../../../src/handoff/body-check.ts';
import { readSection } from '../../../../src/handoff/sections.ts';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const body = await Bun.file(join(workspace, '.stubs', 'pr', 'body.md')).text();
const problems = bodyProblems(body, DEFAULT_BODY_RULES);
const lessons = lessonsOf(readSection(body, 'handoff') ?? '');
const ruled = lessons.some(
  (lesson) =>
    lesson.form === 'rule' && lesson.refs.some((ref) => ref.endsWith('#9')),
);
if (!ruled)
  problems.push(
    `no Lesson line names its rule #9 (found: ${lessons.map((lesson) => lesson.form).join(', ') || 'no Lesson line'})`,
  );
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}
