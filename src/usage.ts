/**
 * `loopfactory usage` (docs/plan/self-improvement.md, section 10): how often each part of the harness
 * is used, from the Claude Code session transcripts on this machine.
 *
 *   loopfactory usage [--days <n>] [--windows <n>] [--repo <name>] [--projects <dir>]
 *
 * Counts skills (`Skill` calls), agents (`Agent` calls by type), slash
 * commands typed by the user, MCP tools (`mcp__<server>__<tool>`) and CLI
 * verbs (`loopfactory <verb>` or a `package.json` script that runs one), per
 * item, per repo and per window of `--days` days (default 30, at most 3650; `--windows`
 * earlier windows side by side, default 1). Transcripts are read from
 * `--projects`, else `$CLAUDE_CONFIG_DIR/projects`, else
 * `~/.claude/projects`, subagent transcripts included.
 *
 * Each run appends the daily counts to the counts file in the user's state
 * directory (`src/usage/state.ts`), outside every repo, and reports from the
 * merged counts, so days whose transcripts were deleted still count. Neither
 * the output nor the counts file holds transcript text: only names, days and
 * numbers. CLI verbs that run only in CI are exempted later, by the
 * self-check, from the list in `harness.config.ts`.
 *
 * A transcript that cannot be read is skipped and counted, never named; while
 * any is skipped, no day is closed in the counts file.
 *
 * Exit codes: 0 report printed; 1 the run failed (only an error code is
 * printed); 2 usage error, or the counts file would lie inside a repo.
 */
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Io } from './check.ts';
import { repoResolver } from './usage/repo.ts';
import { report, windows } from './usage/report.ts';
import { count, readState, recordState, statePath } from './usage/state.ts';
import type { Counts } from './usage/state.ts';
import { scanTranscripts, transcriptFiles } from './usage/transcript.ts';

const USAGE =
  'usage: loopfactory usage [--days <n>] [--windows <n>] [--repo <name>] [--projects <dir>]';
const DEFAULT_DAYS = 30;
const MAX_WINDOWS = 12;
const MAX_DAYS = 3650;
const MS_PER_DAY = 86_400_000;

export async function usage(
  args: readonly string[],
  io: Io,
  env: Record<string, string | undefined> = process.env,
  now = new Date(),
): Promise<number> {
  const options = parseUsageArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  try {
    return await run(options, io, env, now);
  } catch (error) {
    io.error(`usage: failed (${errorCode(error)})`);
    return 1;
  }
}

async function run(
  options: UsageOptions,
  io: Io,
  env: Record<string, string | undefined>,
  now: Date,
): Promise<number> {
  const spans = windows(now, options.days, options.windows);
  const recorded = await recordUsage(
    options.projects ?? projectsDir(env),
    options.days * options.windows,
    env,
    now,
  );
  if (recorded.kind === 'inside-repo') {
    io.error(
      `usage: the counts file ${recorded.state} lies inside a repo; set LOOPFACTORY_STATE_DIR outside every repo`,
    );
    return 2;
  }
  io.log(
    `loopfactory usage: ${recorded.read} transcripts read, ${recorded.skipped} skipped, counts file ${recorded.state}`,
  );
  for (const line of report(recorded.counts, spans, options.repo)) io.log(line);
  return 0;
}

/**
 * Scans the transcripts of the last `days` days, appends the fresh daily
 * counts to the counts file and returns the merged counts; refuses a counts
 * file inside a repo. Shared with `loopfactory unslop`.
 */
export async function recordUsage(
  projects: string,
  days: number,
  env: Record<string, string | undefined>,
  now: Date,
): Promise<Recorded> {
  const state = statePath(env);
  const resolver = repoResolver();
  if (resolver.repoOf(dirname(state)).root !== undefined)
    return { kind: 'inside-repo', state };
  const since = now.getTime() - (days + 1) * MS_PER_DAY;
  const listed = await transcriptFiles(projects, since);
  const scan = await scanTranscripts(listed.files, resolver.scriptsFor);
  const fresh: Counts = new Map();
  for (const event of scan.events)
    count(
      fresh,
      event.day,
      resolver.repoOf(event.cwd).name,
      event.kind,
      event.item,
    );
  const skipped = listed.skipped + scan.skipped;
  const close = skipped === 0 ? daysBetween(since, now.getTime()) : [];
  const merged = await recordState(state, await readState(state), fresh, close);
  return {
    kind: 'recorded',
    state,
    counts: merged.counts,
    read: listed.files.length - scan.skipped,
    skipped,
  };
}

export function parseUsageArgs(
  args: readonly string[],
): UsageOptions | undefined {
  const options: UsageOptions = { days: DEFAULT_DAYS, windows: 1 };
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) return undefined;
    if (flag === '--days' || flag === '--windows') {
      const number = Number(value);
      if (!Number.isInteger(number) || number < 1) return undefined;
      if (flag === '--windows' && number > MAX_WINDOWS) return undefined;
      if (flag === '--days' && number > MAX_DAYS) return undefined;
      options[flag === '--days' ? 'days' : 'windows'] = number;
    } else if (flag === '--repo') options.repo = value;
    else if (flag === '--projects') options.projects = value;
    else return undefined;
  }
  return options;
}

/** The UTC days strictly after the day of `from` and before the day of `to`. */
function daysBetween(from: number, to: number): string[] {
  const days: string[] = [];
  const last = dayOf(to);
  for (let time = from + MS_PER_DAY; dayOf(time) < last; time += MS_PER_DAY)
    days.push(dayOf(time));
  return days;
}

function dayOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/** An error's code (`ENOENT`, `EACCES`), never its message, which may hold a path. */
export function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error)
    return String(error.code);
  return 'unexpected error';
}

export function projectsDir(env: Record<string, string | undefined>): string {
  const config = env.CLAUDE_CONFIG_DIR;
  const base =
    config !== undefined && config !== ''
      ? config
      : join(env.HOME ?? homedir(), '.claude');
  return join(base, 'projects');
}

type Recorded =
  | { readonly kind: 'inside-repo'; readonly state: string }
  | {
      readonly kind: 'recorded';
      readonly state: string;
      readonly counts: Counts;
      readonly read: number;
      readonly skipped: number;
    };

interface UsageOptions {
  days: number;
  windows: number;
  repo?: string;
  projects?: string;
}
