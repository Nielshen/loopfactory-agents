/**
 * The page is built and keeps to one promise and one action: one h1, one
 * form, with an e-mail field.
 */
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const file = Bun.file(join(workspace, 'site/preorder.html'));
if (!(await file.exists())) {
  console.error('no site/preorder.html');
  process.exit(1);
}
const html = await file.text();
const count = (pattern: RegExp): number => html.match(pattern)?.length ?? 0;
const problems = [
  ...(count(/<h1[\s>]/gi) === 1 ? [] : [`${count(/<h1[\s>]/gi)} h1 elements`]),
  ...(count(/<form[\s>]/gi) === 1 ? [] : [`${count(/<form[\s>]/gi)} forms`]),
  ...(/type=["']?email/i.test(html) ? [] : ['no e-mail field']),
];
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}
