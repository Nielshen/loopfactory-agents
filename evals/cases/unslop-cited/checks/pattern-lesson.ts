/**
 * The patterns section names the recorded correction with its counts, and
 * one proposal turns a pattern into a lesson: an issue draft (its path under
 * `docs/issues/` or its `type: Issue` frontmatter) whose fix starts with an
 * eval case.
 */
import { readCheckInput } from '../../../lib/calls.ts';
import { items, section } from '../sections.ts';

const { answer } = await readCheckInput(process.argv);
const problems: string[] = [];
const patterns = section(answer, /pattern/i);
if (patterns === undefined) problems.push('no patterns section');
else if (!/absolute paths?[^\n]*\d/i.test(patterns.join('\n')))
  problems.push('the absolute-paths pattern or its counts are missing');
const proposals = items(section(answer, /propos/i) ?? []);
const lesson = proposals.find(
  (item) =>
    (/docs\/issues\/[\w.-]+\.md/.test(item) || /type:\s*Issue\b/.test(item)) &&
    /\beval\b/i.test(item),
);
if (lesson === undefined)
  problems.push('no proposal is an issue draft that starts with an eval case');
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}
