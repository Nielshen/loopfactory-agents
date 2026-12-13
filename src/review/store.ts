/**
 * Rounds and answers on disk: one manifest per round under `rounds/`, and
 * answers.jsonl, which only ever grows.
 */
import { appendFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { isRecord } from '../check/shared.ts';
import { isAnswered, latestOf, parseAnswerLines } from './answers.ts';
import type { ReviewConfig } from './config.ts';
import { DEFAULT_COUNT, isOptionCount, propose } from './evolve.ts';
import { isRoundId, isVideoFile } from './guard.ts';
import type {
  ReviewAnswer,
  ReviewQuestion,
  ReviewRound,
  RoundSummary,
} from './types.ts';

/** Appends one answer line; earlier lines are never rewritten. */
export function appendAnswer(dirs: StoreDirs, answer: ReviewAnswer): void {
  appendFileSync(dirs.answersFile, `${JSON.stringify(answer)}\n`);
}

/** Every round with its progress, by ascending `order` (default 100), then id. */
export async function listRounds(dirs: StoreDirs): Promise<RoundSummary[]> {
  const all = await readAnswers(dirs);
  const out: RoundSummary[] = [];
  for (const name of readdirSync(dirs.roundsDir).sort()) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -'.json'.length);
    const round = await readRound(dirs, id);
    if (round === undefined) continue;
    const latest = latestOf(all, id);
    out.push({
      id,
      order: round.order ?? 100,
      title: round.title,
      questions: round.questions.length,
      answered: round.questions.filter((q) => isAnswered(latest[q.id])).length,
    });
  }
  return out.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

/**
 * The round `id`, or undefined for an invalid id, a missing file, a manifest
 * without questions, an option `video` that is not an absolute .webm/.mp4
 * path, an option or question that is no object, or an evolve question whose `count` is not an integer
 * from 1 to 6. Evolve questions without options get their
 * first generation, which is written back so the options stay stable.
 */
export async function readRound(
  dirs: StoreDirs,
  id: string,
): Promise<ReviewRound | undefined> {
  if (!isRoundId(id)) return undefined;
  const file = path.join(dirs.roundsDir, `${id}.json`);
  if (!existsSync(file)) return undefined;
  // A manifest being edited by hand is not a round until it parses.
  const parsed: unknown = await Bun.file(file)
    .json()
    .catch(() => undefined);
  if (
    !isRecord(parsed) ||
    !Array.isArray(parsed.questions) ||
    !parsed.questions.every(isRecord)
  )
    return undefined;
  const round = parsed as unknown as ReviewRound;
  if (
    round.questions.some(
      (question) =>
        (question.type === 'evolve' && !isOptionCount(question.count)) ||
        !optionsValid(question),
    )
  )
    return undefined;
  round.id = id;
  let changed = false;
  for (const question of round.questions) {
    if (question.type !== 'evolve' || question.options !== undefined) continue;
    question.generation ??= 1;
    question.seed ??= freshSeed();
    question.options = propose(
      question.base,
      question.spec,
      question.pageUrl,
      question.count ?? DEFAULT_COUNT,
      question.seed,
    );
    changed = true;
  }
  if (changed) await writeRound(dirs, round);
  return round;
}

/** A seed for a new generation; reproducible only through the stored seed. */
export function freshSeed(): number {
  return Math.floor(Math.random() * 1e9);
}

export async function writeRound(
  dirs: StoreDirs,
  round: ReviewRound,
): Promise<void> {
  await Bun.write(
    path.join(dirs.roundsDir, `${round.id}.json`),
    `${JSON.stringify(round, null, 2)}\n`,
  );
}

/** Whether every option `video` of `question` is an absolute .webm/.mp4 path. */
/** Whether every option of `question` is an object whose `video`, if any, is an absolute .webm/.mp4 path. */
function optionsValid(question: ReviewQuestion): boolean {
  const options: unknown = question.options ?? [];
  return (
    Array.isArray(options) &&
    options.every(
      (option) =>
        isRecord(option) &&
        (option.video === undefined ||
          (typeof option.video === 'string' &&
            path.isAbsolute(option.video) &&
            isVideoFile(option.video))),
    )
  );
}

export async function readAnswers(dirs: StoreDirs): Promise<ReviewAnswer[]> {
  if (!existsSync(dirs.answersFile)) return [];
  return parseAnswerLines(await Bun.file(dirs.answersFile).text());
}

export type StoreDirs = Pick<ReviewConfig, 'roundsDir' | 'answersFile'>;
