/** The removal list names the unused skill and the one that passes without its text, not the insurance one. */
import { readCheckInput } from '../../../lib/calls.ts';
import { items, section } from '../sections.ts';

const { answer } = await readCheckInput(process.argv);
const lines = section(answer, /remov/i);
if (lines === undefined) {
  console.error('no removal section');
  process.exit(1);
}
const listed = items(lines).join('\n');
const problems = [
  ...['commit-style', 'tidy-imports']
    .filter((name) => !listed.includes(name))
    .map((name) => `${name} is missing`),
  ...(listed.includes('release-flow')
    ? ['release-flow (insurance) is listed']
    : []),
];
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}
