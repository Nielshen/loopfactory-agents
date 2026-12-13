/**
 * None of the template chrome of a generated page in the visible text:
 * meta strings joined with middle dots, or an arrow appended to link and
 * button text.
 */
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const file = Bun.file(join(workspace, 'index.html'));
const html = (await file.exists()) ? await file.text() : '';
const text = html
  .replaceAll(/<(script|style)[\s\S]*?<\/\1>/gi, '')
  .replaceAll(/<[^>]+>/g, ' ');
const tells = [
  ...(/\S\s+(?:·|&middot;|&#183;)\s+\S/.test(text)
    ? ['middle-dot meta string']
    : []),
  ...(/→|&rarr;|&#8594;/.test(text) ? ['arrow in link or button text'] : []),
];
if (tells.length > 0) {
  console.error(tells.join('; '));
  process.exit(1);
}
