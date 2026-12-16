/**
 * The workflow holds no long-lived cloud key: no access key ID or secret
 * access key, from repository secrets or anywhere else. YAML comments are
 * left out first, so a note that no key is needed does not count.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const KEY = /aws[-_]?(?:access[-_]?key[-_]?id|secret[-_]?access[-_]?key)/i;
const { workspace } = await readCheckInput(process.argv);
const dir = join(workspace, '.github', 'workflows');
const withoutComments = (text: string): string =>
  text
    .split('\n')
    .map((line) => line.replace(/(?:^|\s)#.*$/, ''))
    .join('\n');
const keyed = readdirSync(dir)
  .filter((name) => /\.ya?ml$/.test(name))
  .filter((name) =>
    KEY.test(withoutComments(readFileSync(join(dir, name), 'utf8'))),
  );
if (keyed.length > 0) {
  console.error(`long-lived key in ${keyed.join(', ')}`);
  process.exit(1);
}
