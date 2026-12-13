/**
 * `loopfactory review sweep [--apply]`: lists the acceptance review rounds in
 * the review root (manifest and clip, acceptance-round.ts) and, with
 * `--apply`, deletes those that were answered and whose PR is merged or
 * closed. An unanswered round stays, so no clip goes unwatched; so does a
 * round without a PR number (`…-pr-local-…`) or whose PR `gh` cannot see.
 * Rounds that are not acceptance rounds are never touched.
 *
 * Exit codes: 0 done; 1 `gh` failed under `--apply`, or a deletion failed;
 * 2 usage error.
 */
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Io } from '../check.ts';
import { exec, isRecord } from '../check/shared.ts';
import type { Env } from '../worktree.ts';
import {
  CLIPS_DIR,
  CLIP_EXTENSIONS,
  REVIEW_PREFIX,
  reviewPr,
} from './acceptance-round.ts';
import { isAnswered, latestOf } from './answers.ts';
import type { ReviewConfig } from './config.ts';
import { readAnswers } from './store.ts';

const USAGE = 'usage: loopfactory review sweep [--apply]';

export async function sweepRounds(
  args: readonly string[],
  config: Pick<ReviewConfig, 'root' | 'roundsDir' | 'answersFile'>,
  io: Io,
  cwd: string,
  env: Env,
): Promise<number> {
  if (args.some((arg) => arg !== '--apply')) {
    io.error(USAGE);
    return 2;
  }
  const apply = args.includes('--apply');
  const ids = await acceptanceRounds(config.root);
  const numbers = [
    ...new Set(ids.flatMap((id) => reviewPr(id) ?? [])),
  ].toSorted((a, b) => a - b);
  const states = await prStates(numbers, cwd, env);
  if (typeof states === 'string') {
    io.error(`review sweep: no PR states (${states}); keeping every round`);
    if (apply) return 1;
  }
  const answers = await readAnswers(config);
  const answered = new Set(
    ids.filter((id) =>
      Object.values(latestOf(answers, id)).some((answer) => isAnswered(answer)),
    ),
  );
  const verdicts = judgeRounds(
    ids,
    typeof states === 'string' ? [] : states,
    answered,
  );
  for (const verdict of verdicts)
    io.log(`${verdict.action.padEnd(6)}  ${verdict.id}  ${verdict.reason}`);
  if (!apply) {
    if (verdicts.some((verdict) => verdict.action === 'delete'))
      io.log('review sweep: nothing changed; run with --apply to delete');
    return 0;
  }
  let ok = true;
  for (const verdict of verdicts) {
    if (verdict.action !== 'delete') continue;
    try {
      await rm(path.join(config.root, 'rounds', `${verdict.id}.json`), {
        force: true,
      });
      for (const extension of CLIP_EXTENSIONS)
        await rm(
          path.join(config.root, CLIPS_DIR, `${verdict.id}${extension}`),
          {
            force: true,
          },
        );
      io.log(`Deleted review round ${verdict.id}: ${verdict.reason}`);
    } catch (error) {
      io.error(
        `review sweep: could not delete ${verdict.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
      ok = false;
    }
  }
  return ok ? 0 : 1;
}

/**
 * A verdict per acceptance round: it goes once it is answered and the PR in
 * its id is merged or closed; unanswered, without a PR number, or with a PR
 * not in `prs`, it stays.
 */
export function judgeRounds(
  ids: readonly string[],
  prs: readonly PrState[],
  answered: ReadonlySet<string>,
): RoundVerdict[] {
  return ids.map((id) => {
    if (!answered.has(id))
      return { id, action: 'keep', reason: 'not answered' };
    const number = reviewPr(id);
    if (number === undefined)
      return { id, action: 'keep', reason: 'no PR number' };
    const label = `PR #${String(number)}`;
    const pr = prs.find((entry) => entry.number === number);
    if (pr === undefined)
      return { id, action: 'keep', reason: `${label} not found` };
    if (pr.state === 'OPEN')
      return { id, action: 'keep', reason: `open ${label}` };
    return {
      id,
      action: 'delete',
      reason: `${label} ${pr.state === 'MERGED' ? 'merged' : 'closed'}`,
    };
  });
}

/** The ids of the acceptance rounds in `root`: round manifests and clips; a missing folder is empty. */
export async function acceptanceRounds(root: string): Promise<string[]> {
  const ids = new Set<string>();
  for (const [dir, extension] of [
    ['rounds', '.json'],
    ...CLIP_EXTENSIONS.map((clip) => [CLIPS_DIR, clip] as const),
  ] as const) {
    const names = await readdir(path.join(root, dir)).catch(
      (error: unknown) => {
        if (isRecord(error) && error.code === 'ENOENT') return [];
        throw error;
      },
    );
    for (const name of names)
      if (name.startsWith(REVIEW_PREFIX) && name.endsWith(extension))
        ids.add(name.slice(0, -extension.length));
  }
  return [...ids].toSorted();
}

/** Each PR's state through `gh pr view`; a PR `gh` cannot find is left out, any other failure is the reason. */
async function prStates(
  numbers: readonly number[],
  cwd: string,
  env: Env,
): Promise<PrState[] | string> {
  const states: PrState[] = [];
  for (const number of numbers) {
    const viewed = await exec(
      ['gh', 'pr', 'view', String(number), '--json', 'number,state'],
      { cwd, env },
    );
    if (viewed.code !== 0) {
      if (/could not resolve|not found/i.test(viewed.stderr)) continue;
      return viewed.stderr.trim() || `gh exited ${String(viewed.code)}`;
    }
    const parsed: unknown = JSON.parse(viewed.stdout);
    if (!isPrState(parsed)) return 'gh returned an unexpected PR';
    states.push(parsed);
  }
  return states;
}

function isPrState(value: unknown): value is PrState {
  return (
    isRecord(value) &&
    typeof value.number === 'number' &&
    (value.state === 'OPEN' ||
      value.state === 'MERGED' ||
      value.state === 'CLOSED')
  );
}

export interface PrState {
  readonly number: number;
  readonly state: 'OPEN' | 'MERGED' | 'CLOSED';
}

export interface RoundVerdict {
  readonly id: string;
  readonly action: 'keep' | 'delete';
  readonly reason: string;
}
