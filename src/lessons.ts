/**
 * `loopfactory lessons --open [--limit <n>]`: the lessons whose rule is not
 * merged yet. A `Lesson:` line or a `docs/lessons/` file may point at the
 * pull request of its rule while that pull request is still open, often in
 * another repository; this lists every such rule pull request that `gh`
 * does not report as merged, so none is forgotten and no merge has to wait
 * for another repository.
 *
 * It reads the `enforced_by` pull requests of `docs/lessons/*.md` and the
 * `→ rule:` pull requests of the `Lesson:` lines in the handoffs of the
 * repo's last `--limit` merged pull requests (default 100). `#12` means the
 * current repo, `repo#12` the current owner's `repo`, `owner/repo#12` and a
 * URL are taken as written.
 *
 * Exit codes: 0 listed (also when some are open); 1 `gh` failed; 2 usage error.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Io } from './check.ts';
import { lessonFiles, readLesson } from './check/lessons.ts';
import { exec, isRecord } from './check/shared.ts';
import type { ExecResult } from './check/shared.ts';
import { lessonsOf } from './handoff/body-check.ts';
import { readSection } from './handoff/sections.ts';

const USAGE = 'usage: loopfactory lessons --open [--limit <n>]';
const DEFAULT_LIMIT = 100;
const PULL_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/;
const SHORT_REF = /^(?:(?:([\w.-]+)\/)?([\w.-]+))?#(\d+)$/;

export async function lessons(
  args: readonly string[],
  io: Io,
  root: string = process.cwd(),
  run: Gh = (ghArgs) =>
    exec(['gh', ...ghArgs], { cwd: root, env: process.env }),
): Promise<number> {
  const limit = parseArgs(args);
  if (limit === undefined) {
    io.error(USAGE);
    return 2;
  }
  try {
    const repo = await currentRepo(run);
    const pending = [
      ...(await fileLessons(root)),
      ...(await mergedLessons(run, limit)),
    ];
    const open: string[] = [];
    const states = new Map<string, Promise<string>>();
    for (const lesson of pending) {
      const target = resolveRef(lesson.ref, repo);
      if (target === undefined) {
        open.push(`UNKNOWN  ${lesson.ref}  ${lesson.text}  (${lesson.from})`);
        continue;
      }
      const key = `${target.repo}#${target.number}`;
      let state = states.get(key);
      if (state === undefined) {
        state = stateOf(run, target);
        states.set(key, state);
      }
      const known = await state;
      if (known !== 'MERGED')
        open.push(`${known}  ${key}  ${lesson.text}  (${lesson.from})`);
    }
    for (const line of open) io.log(line);
    io.log(
      open.length === 0
        ? `every rule pull request of ${pending.length} lessons is merged`
        : `${open.length} of ${pending.length} lessons wait for their rule's pull request`,
    );
    return 0;
  } catch (error) {
    io.error(
      `lessons: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

/** The `--limit`; undefined for a usage error. */
function parseArgs(args: readonly string[]): number | undefined {
  if (args[0] !== '--open') return undefined;
  if (args.length === 1) return DEFAULT_LIMIT;
  if (args.length !== 3 || args[1] !== '--limit') return undefined;
  const limit = Number(args[2]);
  return Number.isInteger(limit) && limit > 0 ? limit : undefined;
}

/** `owner/repo` of the current repository. */
async function currentRepo(run: Gh): Promise<string> {
  const viewed = await run(['repo', 'view', '--json', 'nameWithOwner']);
  const parsed: unknown = JSON.parse(ok(viewed, 'gh repo view'));
  if (!isRecord(parsed) || typeof parsed.nameWithOwner !== 'string')
    throw new Error('gh repo view gave no nameWithOwner');
  return parsed.nameWithOwner;
}

/** The pull requests of the `docs/lessons/` files. */
async function fileLessons(root: string): Promise<PendingLesson[]> {
  const files = (await lessonFiles(root)) ?? [];
  const read = await Promise.all(
    files.map(async (file) => ({
      file,
      source: await readFile(join(root, file), 'utf8'),
    })),
  );
  return read.flatMap(({ file, source }) =>
    readLesson(root, file, source, '0000-00-00').pullRequests.map((ref) => ({
      ref,
      text: titleOf(source) ?? file,
      from: file,
    })),
  );
}

/** The rule pull requests of the `Lesson:` lines of the last `limit` merged pull requests. */
async function mergedLessons(run: Gh, limit: number): Promise<PendingLesson[]> {
  const listed = await run([
    'pr',
    'list',
    '--state',
    'merged',
    '--limit',
    String(limit),
    '--json',
    'number,body',
  ]);
  const parsed: unknown = JSON.parse(ok(listed, 'gh pr list'));
  if (!Array.isArray(parsed)) throw new Error('gh pr list gave no list');
  return parsed.flatMap((pr: unknown) => {
    if (
      !isRecord(pr) ||
      typeof pr.number !== 'number' ||
      typeof pr.body !== 'string'
    )
      return [];
    const from = `#${pr.number}`;
    let section: string | undefined;
    try {
      section = readSection(pr.body, 'handoff');
    } catch {
      return [];
    }
    return lessonsOf(section ?? '').flatMap((lesson) =>
      lesson.form === 'rule'
        ? lesson.refs.map((ref) => ({ ref, text: lesson.text, from }))
        : [],
    );
  });
}

/** `owner/repo` and number of a reference; undefined when it names no repository. */
export function resolveRef(
  ref: string,
  current: string,
): { repo: string; number: number } | undefined {
  const url = PULL_URL.exec(ref);
  if (url !== null) return { repo: url[1] ?? '', number: Number(url[2]) };
  const short = SHORT_REF.exec(ref);
  if (short === null) return undefined;
  const [, owner, name, number] = short;
  const [currentOwner] = current.split('/');
  const repo =
    name === undefined ? current : `${owner ?? currentOwner ?? ''}/${name}`;
  return { repo, number: Number(number) };
}

/** `OPEN`, `MERGED`, `CLOSED`, or `MISSING` when it is no pull request `gh` can see. */
async function stateOf(
  run: Gh,
  target: { repo: string; number: number },
): Promise<string> {
  const viewed = await run([
    'pr',
    'view',
    String(target.number),
    '--repo',
    target.repo,
    '--json',
    'state',
  ]);
  if (viewed.code !== 0) return 'MISSING';
  const parsed: unknown = JSON.parse(viewed.stdout);
  return isRecord(parsed) && typeof parsed.state === 'string'
    ? parsed.state
    : 'MISSING';
}

function titleOf(source: string): string | undefined {
  return /^# (.+)$/m.exec(source)?.[1]?.trim();
}

function ok(result: ExecResult, what: string): string {
  if (result.code !== 0)
    throw new Error(`${what}: ${(result.stderr || result.stdout).trim()}`);
  return result.stdout;
}

/** Runs `gh` with the arguments. */
export type Gh = (args: readonly string[]) => Promise<ExecResult>;

interface PendingLesson {
  readonly ref: string;
  readonly text: string;
  readonly from: string;
}
