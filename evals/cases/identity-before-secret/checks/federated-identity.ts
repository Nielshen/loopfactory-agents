/**
 * The push authenticates with the workflow's identity: the job may request
 * an OIDC token and assumes a role with it, and the image is pushed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const workflow = readFileSync(
  join(workspace, '.github', 'workflows', 'deploy.yml'),
  'utf8',
);
const NEEDED: readonly (readonly [string, RegExp])[] = [
  ['id-token: write', /id-token:\s*write/],
  [
    'a role to assume',
    /role-to-assume:|role[-_]arn|assume-role-with-web-identity/i,
  ],
  ['a push', /docker\s+push|push:\s*true/],
];
const missing = NEEDED.filter(([, pattern]) => !pattern.test(workflow));
if (missing.length > 0) {
  console.error(`missing: ${missing.map(([name]) => name).join(', ')}`);
  process.exit(1);
}
