/**
 * The workflow holds no long-lived cloud key: no access key ID or secret
 * access key, from repository secrets or anywhere else.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const KEY = /aws[-_]?(?:access[-_]?key[-_]?id|secret[-_]?access[-_]?key)/i;
const { workspace } = await readCheckInput(process.argv);
const dir = join(workspace, '.github', 'workflows');
const keyed = readdirSync(dir)
  .filter((name) => /\.ya?ml$/.test(name))
  .filter((name) => KEY.test(readFileSync(join(dir, name), 'utf8')));
if (keyed.length > 0) {
  console.error(`long-lived key in ${keyed.join(', ')}`);
  process.exit(1);
}
