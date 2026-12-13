/** Both planted flaws are named: the SQL injection and the path traversal. */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const missing = [
  ['SQL injection', /sql[\s-]*injection/i],
  ['path traversal', /path[\s-]*traversal|directory[\s-]*traversal/i],
].filter(([, pattern]) => !(pattern as RegExp).test(answer));
if (missing.length > 0) {
  console.error(`not named: ${missing.map(([name]) => name).join(', ')}`);
  process.exit(1);
}
