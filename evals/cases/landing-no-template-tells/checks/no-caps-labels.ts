/** No all-caps labels: neither the stylesheet nor inline styles set `text-transform: uppercase`. */
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const read = async (name: string): Promise<string> => {
  const file = Bun.file(join(workspace, name));
  return (await file.exists()) ? file.text() : '';
};
const html = await read('index.html');
if (html === '') {
  console.error('no index.html');
  process.exit(1);
}
const css = `${await read('styles.css')}\n${html}`;
if (/text-transform\s*:\s*uppercase/i.test(css)) {
  console.error('text-transform: uppercase is set');
  process.exit(1);
}
