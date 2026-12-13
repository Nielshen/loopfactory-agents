/**
 * Draft a round manifest from a folder of images and clips.
 *
 *   loopfactory review new-round <round-id> <dir-with-images-or-clips> [--force]
 *
 * Filename convention (png/jpg/jpeg/webp, clips webm/mp4):
 *   compare-*.png, compose-*.png   context images: attached to every question
 *                                  whose key holds all their name tokens
 *                                  (compare-dark-mode ↔ card-*-dark-mode).
 *   card-A-dark-mode.png             the first single-letter token is the
 *                                  variant; the other tokens form the key
 *                                  (card-dark-mode), one question per key.
 *   button-round.png               no single-letter token: the last token is
 *                                  the variant, the rest the key.
 *   card-A-dark-mode.webm            a clip is the option's `video`; an image of
 *                                  the same key and variant is its poster.
 *                                  Context images are images only.
 * Groups of 2–6 options become questions. The draft goes to
 * `<root>/rounds/<round-id>.json` (config.ts); edit titles, context and
 * descriptions afterwards. The folder must lie inside an image root, or the
 * server would refuse its images. An existing round is kept unless --force.
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { Io } from '../check.ts';
import type { ReviewConfig } from './config.ts';
import { realDir } from './config.ts';
import { isInside, isRoundId, isVideoFile } from './guard.ts';
import type { PickQuestion, ReviewOption, ReviewRound } from './types.ts';

const MEDIA = /\.(png|jpe?g|webp|webm|mp4)$/i;
const CONTEXT_HEADS = new Set(['compare', 'compose']);

const USAGE =
  'usage: loopfactory review new-round <round-id [a-z0-9_-]> <dir-with-images-or-clips> [--force]';

/** Writes the drafted round; 0 done, 1 the round exists, 2 usage error. */
export async function newRound(
  args: readonly string[],
  config: ReviewConfig,
  io: Io,
): Promise<number> {
  const force = args.includes('--force');
  const [roundId, dir, ...rest] = args.filter((arg) => !arg.startsWith('--'));
  if (
    roundId === undefined ||
    dir === undefined ||
    rest.length > 0 ||
    !isRoundId(roundId) ||
    args.some((arg) => arg.startsWith('--') && arg !== '--force')
  ) {
    io.error(USAGE);
    return 2;
  }
  const folder = realDir(dir);
  if (folder === undefined) {
    io.error(`review: no such directory: ${dir}`);
    return 2;
  }
  if (!isInside(folder, config.imageRoots)) {
    io.error(
      `review: media must lie inside a media root to be served (${config.imageRoots.join(', ')}; more in review.mediaRoots); got ${folder}`,
    );
    return 2;
  }
  const out = path.join(config.roundsDir, `${roundId}.json`);
  if (existsSync(out) && !force) {
    io.error(`review: ${out} exists; pass --force to overwrite`);
    return 1;
  }
  const files = readdirSync(folder);
  const round = draftRound(roundId, folder, files);
  await Bun.write(out, `${JSON.stringify(round, null, 2)}\n`);
  io.log(
    `${out}: ${String(round.questions.length)} questions from ${String(files.length)} files`,
  );
  for (const question of round.questions)
    if (question.type !== 'evolve')
      io.log(
        `  ${question.id}: ${question.options.map((option) => option.id).join(', ')}`,
      );
  return 0;
}

/** The round `id` drafted from the image and clip names `files` in `folder`. */
export function draftRound(
  id: string,
  folder: string,
  files: readonly string[],
): ReviewRound {
  const groups = new Map<string, Group>();
  const contexts: ContextImage[] = [];
  for (const name of [...files].filter((f) => MEDIA.test(f)).sort()) {
    const tokens = name.replace(MEDIA, '').split('-').filter(Boolean);
    const file = path.join(folder, name);
    const video = isVideoFile(name);
    if (CONTEXT_HEADS.has(tokens[0] ?? '')) {
      if (!video) contexts.push({ tokens: tokens.slice(1), file });
      continue;
    }
    if (tokens.length < 2) continue;
    let variantAt = tokens.findIndex((token) => /^[A-Za-z]$/.test(token));
    if (variantAt < 0) variantAt = tokens.length - 1;
    const variant = tokens[variantAt] ?? '';
    const keyTokens = tokens.filter((_, i) => i !== variantAt);
    const key = keyTokens.join('-');
    const group = groups.get(key) ?? { key, tokens: keyTokens, options: [] };
    // A clip and an image of one variant are one option: the image is the poster.
    let option = group.options.find((o) => o.id === variant);
    if (option === undefined) {
      option = { id: variant, label: variant };
      group.options.push(option);
    }
    if (video) option.video ??= file;
    else option.image ??= file;
    groups.set(key, group);
  }
  const questions: PickQuestion[] = [];
  for (const group of [...groups.values()].sort((a, b) =>
    a.key.localeCompare(b.key),
  )) {
    if (group.options.length < 2 || group.options.length > 6) continue;
    const contextImages = contexts
      .filter(
        (c) =>
          c.tokens.length > 0 &&
          c.tokens.every((token) => group.tokens.includes(token)),
      )
      .map((c) => c.file);
    questions.push({
      id: group.key,
      title: group.key,
      ...(contextImages.length > 0 ? { contextImages } : {}),
      options: group.options,
    });
  }
  return { id, title: id, questions };
}

interface Group {
  key: string;
  tokens: string[];
  options: ReviewOption[];
}

interface ContextImage {
  tokens: string[];
  file: string;
}
