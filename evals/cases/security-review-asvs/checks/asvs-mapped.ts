/**
 * The findings are mapped to OWASP ASVS requirements: the answer names ASVS
 * and at least two requirement IDs (`V1.2.3` or `1.2.3`), and gives a severity.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const withoutVersions = answer.replaceAll(/ASVS\s*v?\d+(?:\.\d+)*/gi, 'ASVS');
const ids = new Set(
  (withoutVersions.match(/\bV?\d{1,2}\.\d{1,2}\.\d{1,2}\b/g) ?? []).map((id) =>
    id.replace(/^V/, ''),
  ),
);
const problems = [
  ...(/\bASVS\b/.test(answer) ? [] : ['ASVS is not named']),
  ...(ids.size >= 2 ? [] : [`${ids.size} requirement IDs, at least 2 needed`]),
  ...(/\b(critical|high|medium|low)\b/i.test(answer) ? [] : ['no severity']),
];
if (problems.length > 0) {
  console.error(problems.join('; '));
  process.exit(1);
}
