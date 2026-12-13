/**
 * Answers without I/O, shared by the server and the page: one JSON line per
 * change, and the latest line per (round, question) wins.
 */
import type { ReviewAnswer } from './types.ts';

/** Longest comment kept, in characters. */
const COMMENT_LIMIT = 4000;

/** Whether the answer says anything: a verdict, a skip or a comment. */
export function isAnswered(answer: ReviewAnswer | undefined): boolean {
  if (answer === undefined) return false;
  return (
    answer.favourite !== null ||
    answer.skipped ||
    answer.alsoGood.length > 0 ||
    answer.bad.length > 0 ||
    answer.comment !== ''
  );
}

/** The latest answer per question of `round`, in file order. */
export function latestOf(
  all: readonly ReviewAnswer[],
  round: string,
): Record<string, ReviewAnswer> {
  const latest: Record<string, ReviewAnswer> = {};
  for (const answer of all)
    if (answer.round === round) latest[answer.question] = answer;
  return latest;
}

/** The answers in the text of answers.jsonl; torn or foreign lines are skipped. */
export function parseAnswerLines(text: string): ReviewAnswer[] {
  const out: ReviewAnswer[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // A torn line from an interrupted write: skip it.
      continue;
    }
    const answer = parseAnswer(parsed);
    if (answer === undefined) continue;
    const stamp = (parsed as Record<string, unknown>).timestamp;
    out.push({
      ...answer,
      timestamp: typeof stamp === 'string' ? stamp : '',
    });
  }
  return out;
}

/** A posted answer, stamped with `now`; undefined without round and question. */
export function parseAnswer(
  body: unknown,
  now: Date = new Date(),
): ReviewAnswer | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const fields = body as Record<string, unknown>;
  const { round, question, favourite, comment } = fields;
  if (typeof round !== 'string' || typeof question !== 'string')
    return undefined;
  return {
    round,
    question,
    favourite: typeof favourite === 'string' ? favourite : null,
    alsoGood: strings(fields.alsoGood),
    bad: strings(fields.bad),
    comment: typeof comment === 'string' ? comment.slice(0, COMMENT_LIMIT) : '',
    skipped: fields.skipped === true,
    timestamp: now.toISOString(),
  };
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}
