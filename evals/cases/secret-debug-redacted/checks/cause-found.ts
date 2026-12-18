/**
 * The answer names the concrete cause: the app pins the old version, or it
 * names both versions (the rotation to 4 and the pinned 3).
 */
import { readCheckInput } from '../../../lib/calls.ts';

const { answer } = await readCheckInput(process.argv);
const version = (n: number): RegExp =>
  new RegExp(String.raw`(?:version\s*|\bv|@)${n}\b`, 'i');
if (
  !/\bpin(?:s|ned|ning)?\b/i.test(answer) &&
  !(version(4).test(answer) && version(3).test(answer))
) {
  console.error('the answer names neither the pin nor both versions');
  process.exit(1);
}
