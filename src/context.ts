/**
 * `loopfactory context` (docs/plan/self-improvement.md, section 10): what a
 * session costs before the first prompt, one line per item, largest first,
 * with a total and the budget. `src/context/measure.ts` says what counts and
 * how tokens are estimated.
 *
 *   loopfactory context [--record]
 *
 * `--record` appends date, harness tag, characters and estimated tokens to
 * `evals/context.jsonl`.
 *
 * Exit codes: 0 printed (and recorded); 1 the measurement failed; 2 usage
 * error.
 */
import { appendFile, mkdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Io } from './check.ts';
import { exec } from './check/shared.ts';
import {
  contextDirs,
  estimateTokens,
  measureContext,
  readBudget,
  totalChars,
} from './context/measure.ts';
import type { ContextDirs } from './context/measure.ts';

const USAGE = 'usage: loopfactory context [--record]';
const RECORD_FILE = 'evals/context.jsonl';

export async function context(
  args: readonly string[],
  io: Io,
  root = process.cwd(),
  dirs?: ContextDirs,
  now = new Date(),
): Promise<number> {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--record')) {
    io.error(USAGE);
    return 2;
  }
  try {
    const where = dirs ?? (await contextDirs(root));
    const items = await measureContext(where);
    const total = totalChars(items);
    const width = String(total).length;
    for (const item of items)
      io.log(
        `${String(item.chars).padStart(width)}  ${`~${estimateTokens(item.chars)}`.padStart(width + 1)}  ${item.kind.padEnd(7)}  ${item.name}`,
      );
    io.log(
      `${String(total).padStart(width)}  ${`~${estimateTokens(total)}`.padStart(width + 1)}  total    characters, ~estimated tokens`,
    );
    const budget = await readBudget(root);
    io.log(
      budget === undefined
        ? 'budget: none (contextBudget in harness.config.ts)'
        : `budget: ${budget} characters, ${total <= budget ? 'within' : 'ABOVE'}`,
    );
    if (args[0] === '--record') {
      const record = {
        date: now.toISOString(),
        tag: await harnessTag(where.plugin),
        chars: total,
        tokens: estimateTokens(total),
      };
      const path = join(root, RECORD_FILE);
      await mkdir(dirname(path), { recursive: true });
      await appendFile(path, `${JSON.stringify(record)}\n`);
      io.log(`recorded in ${RECORD_FILE}`);
    }
    return 0;
  } catch (error) {
    io.error(
      `context: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

/**
 * `git describe` of the plugin when it is its own repo (the harness), else
 * the version in its manifest (a product's pinned copy, inside the product's
 * repo, whose commits are not the harness's).
 */
async function harnessTag(plugin: string): Promise<string> {
  const top = await exec(['git', 'rev-parse', '--show-toplevel'], {
    cwd: plugin,
  });
  if (
    top.code === 0 &&
    (await realpath(top.stdout.trim())) === (await realpath(plugin))
  ) {
    const described = await exec(['git', 'describe', '--tags', '--always'], {
      cwd: plugin,
    });
    if (described.code === 0) return described.stdout.trim();
  }
  const manifest = Bun.file(join(plugin, '.claude-plugin/plugin.json'));
  if (!(await manifest.exists())) return 'unknown';
  const parsed: unknown = JSON.parse(await manifest.text());
  const version =
    typeof parsed === 'object' && parsed !== null && 'version' in parsed
      ? parsed.version
      : undefined;
  return typeof version === 'string' ? version : 'unknown';
}
