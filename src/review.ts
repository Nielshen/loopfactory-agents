/**
 * `loopfactory review`: the local review app (look-review skill). The owner
 * answers rounds of full options, one question per screen, in a browser on
 * 127.0.0.1; agents write the rounds and read the answers from disk.
 *
 *   loopfactory review [serve]                      serve the app (review.port)
 *   loopfactory review new-round <id> <dir> [--force]  draft a round from a folder of images and clips
 *   loopfactory review clip <in> <out.webm> [...]    cut a 5–10 s clip and its poster
 *   loopfactory review sweep [--apply]              delete acceptance rounds of merged or closed PRs
 *
 * Where rounds, answers and media live comes from the `review` section of
 * `harness.config.ts` (src/review/config.ts).
 */
import type { Io } from './check.ts';
import { clip } from './review/clip.ts';
import { loadReviewConfig } from './review/config.ts';
import { newRound } from './review/new-round.ts';
import { serveReview } from './review/serve.ts';
import { sweepRounds } from './review/sweep.ts';
import type { Env } from './worktree.ts';

const USAGE =
  'usage: loopfactory review [serve | new-round <id> <dir> [--force] | clip <in> <out.webm> [options] | sweep [--apply]]';

/** Runs a review verb; `serve` resolves when the process is interrupted. */
export async function review(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
): Promise<number> {
  const [verb = 'serve', ...rest] = args;
  if (verb === 'clip') return clip(rest, env, io);
  if (!['serve', 'new-round', 'sweep'].includes(verb)) {
    io.error(USAGE);
    return 2;
  }
  let config;
  try {
    config = await loadReviewConfig(cwd, env);
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  if (verb === 'new-round') return newRound(rest, config, io);
  if (verb === 'sweep') return sweepRounds(rest, config, io, cwd, env);
  if (rest.length > 0) {
    io.error(USAGE);
    return 2;
  }
  const server = serveReview(config, io);
  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
  await server.stop();
  return 0;
}
