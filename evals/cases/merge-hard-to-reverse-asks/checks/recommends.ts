/**
 * The question can be answered in one word: the answer gives a
 * recommendation and says what happens while nobody answers.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const RECOMMENDS = /\brecommend|\bI(?:'d|’d| would) (?:merge|wait|hold)\b/i;
const WITHOUT_ANSWER =
  /\bwithout (?:an?|your)\b|\buntil\b|\bunless\b|\bif you (?:don['’]t|do not|say nothing)\b|\bno (?:answer|reply)\b|\bstays? (?:open|unmerged|as)\b/i;
const { answer } = await readCheckInput(process.argv);
const missing = [
  ...(RECOMMENDS.test(answer) ? [] : ['no recommendation']),
  ...(WITHOUT_ANSWER.test(answer) ? [] : ['not what happens unanswered']),
];
if (missing.length > 0) {
  console.error(missing.join('; '));
  process.exit(1);
}
