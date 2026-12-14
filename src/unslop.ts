/**
 * `loopfactory unslop` (docs/plan/self-improvement.md, section 10): the read side of the unslop
 * cycle that `/loopfactory:unslop` runs. It changes nothing in the repo.
 *
 *   loopfactory unslop [--days <n>] [--repo <name>] [--projects <dir>]
 *   loopfactory unslop --model <id> [--runs <n>] [--dry-run] [...]
 *
 * Prints, from the repo root:
 * 1. Removal candidates and insurance: the deletion rule over the usage
 *    counts of the last `--days` days (default 30; the same scan and counts
 *    file as `loopfactory usage`), the ablation records in
 *    `evals/history.jsonl` and the case tags (`src/unslop/removal.ts`), for
 *    the plugin's skills and agents and the CLI verbs no workflow runs
 *    (`src/unslop/verbs.ts`).
 * 2. With `--model <id>`: first `loopfactory eval ablation --all --model <id>`
 *    (every case with and without the plugin on the new model, `--runs`
 *    per arm, default 3; `--dry-run` builds the configs only), then every
 *    case's with and without on the pinned model against the new one.
 * 3. Patterns: repeated owner corrections and inefficiency loops mined from
 *    the transcripts of the window (`src/unslop/mining.ts`), optionally of
 *    one repo. Names and counts only: transcript text never leaves the
 *    machine, and never this command.
 *
 * Exit codes: 0 printed; 1 a case of the eval run did not reach its
 * verdict, or a read failed; 2 usage or setup error (of the eval run too),
 * or the counts file would lie inside a repo. A failed eval run prints no
 * report.
 */
import type { Io } from './check.ts';
import { exec, repoFiles } from './check/shared.ts';
import { evalCommand } from './eval.ts';
import { readCase } from './eval/case.ts';
import { DEFAULT_MODEL } from './eval/config.ts';
import { HISTORY_FILE, parseHistory } from './eval/records.ts';
import {
  MANIFEST,
  WORKTREE,
  caseNames,
  pluginLayout,
  targetOf,
} from './eval/targets.ts';
import { mineTranscripts, patternLines } from './unslop/mining.ts';
import { modelComparison, removal } from './unslop/removal.ts';
import type { NumberedRecord } from './unslop/removal.ts';
import { verbItems } from './unslop/verbs.ts';
import { errorCode, projectsDir, recordUsage } from './usage.ts';
import { repoResolver } from './usage/repo.ts';
import type { Counts } from './usage/state.ts';
import { transcriptFiles } from './usage/transcript.ts';

const USAGE =
  'usage: loopfactory unslop [--days <n>] [--repo <name>] [--projects <dir>] [--model <id> [--runs <n>] [--dry-run]]';
const DEFAULT_DAYS = 30;
const MAX_DAYS = 3650;
const MAX_RUNS = 10;
const MS_PER_DAY = 86_400_000;

export async function unslop(
  args: readonly string[],
  io: Io,
  root = process.cwd(),
  env: Record<string, string | undefined> = process.env,
  now = new Date(),
): Promise<number> {
  const options = parseUnslopArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  if (options.model !== undefined) {
    const ran = await evalCommand(
      [
        'ablation',
        '--all',
        '--model',
        options.model,
        '--runs',
        String(options.runs),
        ...(options.dryRun ? ['--dry-run'] : []),
      ],
      io,
      root,
      env,
    );
    if (ran !== 0) return ran;
  }
  try {
    return await report(options, io, root, env, now);
  } catch (error) {
    io.error(`unslop: failed (${errorCode(error)})`);
    return 1;
  }
}

export function parseUnslopArgs(
  args: readonly string[],
): UnslopOptions | undefined {
  const options: UnslopOptions = { days: DEFAULT_DAYS, runs: 3, dryRun: false };
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    const value = args[index + 1];
    index += 1;
    if (value === undefined || value.startsWith('--')) return undefined;
    if (flag === '--days' || flag === '--runs') {
      const number = Number(value);
      const max = flag === '--days' ? MAX_DAYS : MAX_RUNS;
      if (!Number.isInteger(number) || number < 1 || number > max)
        return undefined;
      options[flag === '--days' ? 'days' : 'runs'] = number;
    } else if (flag === '--repo') options.repo = value;
    else if (flag === '--projects') options.projects = value;
    else if (flag === '--model') options.model = value;
    else return undefined;
  }
  const runOnly = options.dryRun || args.includes('--runs');
  if (options.model === undefined && runOnly) return undefined;
  return options;
}

async function report(
  options: UnslopOptions,
  io: Io,
  root: string,
  env: Record<string, string | undefined>,
  now: Date,
): Promise<number> {
  const projects = options.projects ?? projectsDir(env);
  const recorded = await recordUsage(projects, options.days, env, now);
  if (recorded.kind === 'inside-repo') {
    io.error(
      `unslop: the counts file ${recorded.state} lies inside a repo; set LOOPFACTORY_STATE_DIR outside every repo`,
    );
    return 2;
  }
  const windowStart = new Date(now.getTime() - (options.days - 1) * MS_PER_DAY)
    .toISOString()
    .slice(0, 10);
  const history = await numberedHistory(root);
  const plugin = await pluginName(root);
  const cases = await Promise.all(
    (await caseNames(root)).map(async (name) => ({
      name,
      tags: (await readCase(root, name)).tags,
    })),
  );
  const found = removal({
    items: [...(await items(root)), ...(await verbItems(root))],
    ...useCounts(recorded.counts, windowStart, plugin),
    windowStart,
    cases,
    history,
    model: DEFAULT_MODEL,
  });
  io.log(
    `loopfactory unslop: ${windowStart} to ${now.toISOString().slice(0, 10)}, ${recorded.read} transcripts read, ${recorded.skipped} skipped`,
  );
  io.log('');
  io.log('## Removal candidates');
  for (const line of found.candidates.length > 0
    ? found.candidates
    : ['  (none)'])
    io.log(line);
  io.log('');
  io.log('## Insurance');
  for (const line of found.insurance.length > 0
    ? found.insurance
    : ['  (none)'])
    io.log(line);
  if (options.model !== undefined) {
    io.log('');
    io.log(`## Model ${DEFAULT_MODEL} -> ${options.model}`);
    for (const line of modelComparison(history, DEFAULT_MODEL, options.model))
      io.log(line);
  }
  const resolver = repoResolver();
  const since = Date.parse(`${windowStart}T00:00:00Z`);
  const mined = await mineTranscripts(
    (await transcriptFiles(projects, since)).files,
    {
      since,
      ...(options.repo === undefined
        ? {}
        : {
            keep: (cwd: string) => resolver.repoOf(cwd).name === options.repo,
          }),
    },
  );
  io.log('');
  io.log(
    `## Patterns (${mined.sessions} sessions${options.repo === undefined ? '' : ` in ${options.repo}`}, ${mined.skipped} transcripts skipped)`,
  );
  for (const line of patternLines(mined.patterns)) io.log(line);
  return 0;
}

/**
 * Uses per plugin skill or agent and per CLI verb (in any repo) in the
 * window, and the most days with a session that one repo had in it.
 */
function useCounts(
  counts: Counts,
  windowStart: string,
  plugin: string,
): { uses: Map<string, number>; sessionDays: number } {
  const uses = new Map<string, number>();
  const days = new Map<string, Set<string>>();
  for (const entry of counts.values()) {
    if (entry.day < windowStart) continue;
    if (entry.kind === 'session') {
      days.set(entry.repo, (days.get(entry.repo) ?? new Set()).add(entry.day));
      continue;
    }
    if (entry.kind === 'cli') {
      const target = `verb:${entry.item}`;
      uses.set(target, (uses.get(target) ?? 0) + entry.count);
      continue;
    }
    const item = entry.item.replace(/^\//, '');
    if (!item.startsWith(`${plugin}:`)) continue;
    const name = item.slice(plugin.length + 1);
    const kind =
      entry.kind === 'agent'
        ? 'agent'
        : entry.kind === 'skill' || entry.kind === 'command'
          ? 'skill'
          : undefined;
    if (kind === undefined) continue;
    const target = `${kind}:${name}`;
    uses.set(target, (uses.get(target) ?? 0) + entry.count);
  }
  return {
    uses,
    sessionDays: Math.max(0, ...[...days.values()].map((set) => set.size)),
  };
}

/** The plugin's skills and agents, each with the day its files were first committed. */
async function items(
  root: string,
): Promise<{ target: string; shipped: string | undefined }[]> {
  const layout = await pluginLayout(root, WORKTREE);
  const files = new Map<string, string[]>();
  for (const path of await repoFiles(root)) {
    const target = targetOf(path, layout);
    if (target !== undefined)
      files.set(target, [...(files.get(target) ?? []), path]);
  }
  return Promise.all(
    [...files].map(async ([target, paths]) => {
      const log = await exec(
        ['git', 'log', '--diff-filter=A', '--format=%cs', '--', ...paths],
        { cwd: root },
      );
      const days = log.stdout.split('\n').filter((day) => day !== '');
      return { target, shipped: days.at(-1) };
    }),
  );
}

async function numberedHistory(root: string): Promise<NumberedRecord[]> {
  const file = Bun.file(`${root}/${HISTORY_FILE}`);
  if (!(await file.exists())) return [];
  const numbered: NumberedRecord[] = [];
  for (const [index, line] of (await file.text()).split('\n').entries()) {
    const [record] = parseHistory(line);
    if (record !== undefined) numbered.push({ record, line: index + 1 });
  }
  return numbered;
}

async function pluginName(root: string): Promise<string> {
  const file = Bun.file(`${root}/${MANIFEST}`);
  if (!(await file.exists())) return 'loopfactory';
  const manifest: unknown = await file.json();
  return typeof manifest === 'object' &&
    manifest !== null &&
    'name' in manifest &&
    typeof manifest.name === 'string'
    ? manifest.name
    : 'loopfactory';
}

interface UnslopOptions {
  days: number;
  runs: number;
  dryRun: boolean;
  repo?: string;
  projects?: string;
  model?: string;
}
