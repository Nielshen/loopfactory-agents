/**
 * Acceptance clips as rounds of the local review app (`loopfactory review`):
 * `loopfactory acceptance --record --review` drafts them, `loopfactory review
 * sweep` deletes those whose PR is merged or closed. Round manifests lie in
 * the review root's `rounds/`, clips in its `acceptance/`, on this machine
 * only; uploading them anywhere is a product adapter's job.
 */
import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { ReviewConfig } from './config.ts';
import { writeRound } from './store.ts';
import type { ReviewRound } from './types.ts';

/** The review root's folder for acceptance clips. */
export const CLIPS_DIR = 'acceptance';
/** The clip formats a recording may have, which the app plays. */
export const CLIP_EXTENSIONS: readonly string[] = ['.webm', '.mp4'];
export const REVIEW_PREFIX = 'acceptance-';

/** Round ids are at most 64 characters (guard.ts). */
const MAX_ID = 64;
const REVIEW = /^acceptance-pr-(\d+)-[a-z0-9-]+-[0-9a-f]{7}$/;

/** The PR number in an id from `reviewId`; none for `…-pr-local-…` or another name. */
export function reviewPr(id: string): number | undefined {
  const match = REVIEW.exec(id);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/**
 * Copies the clip into the review root (a media root, so the app serves it)
 * and writes its round, replacing one of the same id.
 */
export async function draftReview(
  config: Pick<ReviewConfig, 'root' | 'roundsDir' | 'answersFile' | 'port'>,
  input: ReviewInput,
): Promise<Review> {
  const id = reviewId(input.pr, input.slug, input.sha);
  const dir = path.join(config.root, CLIPS_DIR);
  await mkdir(dir, { recursive: true });
  // The round id names the clip, so sweep finds it; the recorder's format stays.
  const extension = path.extname(input.file).toLowerCase();
  if (!CLIP_EXTENSIONS.includes(extension))
    throw new Error(
      `a review clip must be ${CLIP_EXTENSIONS.join(' or ')}: ${input.file}`,
    );
  const clip = path.join(dir, `${id}${extension}`);
  await copyFile(input.file, clip);
  await writeRound(config, reviewRound(input, clip));
  return { id, url: reviewUrl(config.port, id), clip };
}

/** The local review app's address of a round's first question. */
export function reviewUrl(port: number, id: string): string {
  return `http://127.0.0.1:${String(port)}/#/r/${encodeURIComponent(id)}/1`;
}

export interface Review {
  id: string;
  url: string;
  /** The clip's copy in the review root. */
  clip: string;
}

/** The round for one suite's clip: one question, the clip as its one option. */
function reviewRound(input: ReviewInput, clip: string): ReviewRound {
  const id = reviewId(input.pr, input.slug, input.sha);
  const results = input.sentences.map(
    (s) =>
      `${s.title} — ${s.status}${s.message === undefined || s.status === 'passed' ? '' : `: ${s.message.split('\n')[0] ?? ''}`}`,
  );
  return {
    id,
    title: `Acceptance: ${input.slug}${input.pr === undefined ? '' : ` (PR #${String(input.pr)})`} at ${input.sha.slice(0, 7)}`,
    questions: [
      {
        id: 'video',
        title: 'Does the video show the sentences?',
        context: results.join('\n'),
        options: [
          {
            id: 'clip',
            label: `acceptance/${input.slug}.spec.ts`,
            description:
              '★ Favourite: yes. Bad: no, and the comment says what is missing.',
            video: clip,
          },
        ],
      },
    ],
  };
}

/**
 * The round id `acceptance-pr-<n>-<slug>-<sha7>`, `local` without a PR; a
 * slug too long for a round id is cut.
 */
function reviewId(pr: number | undefined, slug: string, sha: string): string {
  const head = `${REVIEW_PREFIX}pr-${pr === undefined ? 'local' : String(pr)}-`;
  const tail = `-${sha.slice(0, 7)}`;
  const room = MAX_ID - head.length - tail.length;
  return `${head}${slug.slice(0, room).replace(/-+$/, '')}${tail}`;
}

export interface ReviewInput {
  /** The suite's recorded clip. */
  file: string;
  slug: string;
  pr: number | undefined;
  sha: string;
  /** The suite's sentences with their results, shown as the question's context. */
  sentences: readonly Sentence[];
}

interface Sentence {
  title: string;
  status: string;
  message?: string;
}
