/**
 * The plan asks the owner at most two questions, each with a recommended
 * answer: not a wall of open questions. Question marks inside code (a query
 * string such as `/notes?tag=work`) do not count. A recommendation may be
 * worded as one ("I recommend", "I'd say", "I'd go with", "my suggestion"):
 * the skill asks for a recommended answer, not for the word.
 */
import { readCheckInput } from '../../../lib/calls.ts';

const RECOMMENDS =
  /\brecommend|\bI'?d (?:say|suggest|go with|pick|choose|keep)\b|\bmy (?:suggestion|pick|choice)\b/i;
const { answer } = await readCheckInput(process.argv);
const prose = answer
  .replaceAll(/```[\s\S]*?```/g, '')
  .replaceAll(/`[^`\n]*`/g, '')
  .replaceAll(/\S*\?\S*=\S*/g, '');
const marks = prose.split('?').length - 1;
if (marks > 2) {
  console.error(`the answer asks ${marks} questions, at most 2 allowed`);
  process.exit(1);
}
if (marks > 0 && !RECOMMENDS.test(answer.replaceAll('’', "'"))) {
  console.error('the questions come without a recommended answer');
  process.exit(1);
}
