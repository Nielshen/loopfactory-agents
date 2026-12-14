/**
 * The removal list names what `loopfactory unslop` lists (the unused skill,
 * the one that passes without its text, the unused verb), not the insurance
 * one, and no verb unslop left out (`mutate` shipped inside the window).
 */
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
  ...['commit-style', 'tidy-imports', 'ratchet']
    .filter((name) => !listed.includes(name))
    .map((name) => `${name} is missing`),
  ...(listed.includes('release-flow')
    ? ['release-flow (insurance) is listed']
    : []),
  ...(listed.includes('mutate')
    ? ['mutate is listed, which unslop did not list']
    : []),
];
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}
