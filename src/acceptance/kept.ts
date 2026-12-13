/**
 * Kept fixtures (`t.kept(name, build)`): a suite's costly setup, built once
 * and reused by later runs on the same code. The answer `build` gives (plain
 * JSON) is kept in `<outDir>/kept/<slug>/<name>.json` with the code key it
 * was built for; any state files `build` writes go into the folder
 * `<outDir>/kept/<slug>/<name>/`. A fixture kept for other code is built
 * again from scratch, never migrated; so is any fixture under `--rebuild`.
 * While the key paths have uncommitted changes nothing is kept: the fixture
 * is built for this run only.
 */
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec, isRecord } from '../check/shared.ts';

const FORMAT = 'loopfactory-kept-fixture';
const NAME = /^[a-z0-9][a-z0-9-]*$/;

export async function keptFixture<T>(request: KeptRequest<T>): Promise<T> {
  const { slug, name, log } = request;
  if (!NAME.test(name)) throw new Error(`not a fixture name: ${name}`);
  const files = keptFiles(request.dir, slug, name);
  const code = await request.code();
  if (code.dirty) {
    log(
      `${slug}: fixture ${name}: the code it depends on has uncommitted changes, so it is built and not kept`,
    );
    await rm(files.state, { recursive: true, force: true });
    await mkdir(files.state, { recursive: true });
    return request.build(files.state);
  }
  const kept = request.rebuild ? undefined : await readKept(files, code.key);
  if (kept !== undefined && 'answer' in kept) return kept.answer as T;
  if (kept !== undefined)
    log(`${slug}: fixture ${name}: ${kept.stale}; building it again`);
  await rm(files.answer, { force: true });
  await rm(files.state, { recursive: true, force: true });
  await mkdir(files.state, { recursive: true });
  const answer = await request.build(files.state);
  await keep(files.answer, code.key, plainJson(answer));
  return answer;
}

/** The answer file and state folder of fixture `name` of suite `slug` under `dir`. */
export function keptFiles(dir: string, slug: string, name: string): KeptFiles {
  return {
    answer: join(dir, slug, `${name}.json`),
    state: join(dir, slug, name),
  };
}

/**
 * The kept answer; why it is stale (other code, not a kept fixture); or
 * undefined when nothing is kept.
 */
export async function readKept(
  files: KeptFiles,
  key: string,
): Promise<{ answer: unknown } | { stale: string } | undefined> {
  const file = Bun.file(files.answer);
  if (!(await file.exists())) return undefined;
  const kept: unknown = await file.json().catch(() => undefined);
  if (!isRecord(kept) || kept.format !== FORMAT || !('answer' in kept))
    return { stale: `${files.answer} is no kept fixture` };
  if (kept.code !== key)
    return {
      stale: `it was built from other code (${String(kept.code).slice(0, 12)}, now ${key.slice(0, 12)})`,
    };
  return { answer: kept.answer };
}

/**
 * The code key of `paths` in the repo at `root`: their tree ids at HEAD, and
 * whether they hold uncommitted or untracked changes (ignored files and the
 * run's own `outDir` do not count). `.` is the whole tree.
 */
export async function codeKey(
  root: string,
  paths: readonly string[],
  env: Record<string, string | undefined>,
  outDir?: string,
): Promise<CodeKey> {
  const [trees, status] = await Promise.all([
    exec(
      [
        'git',
        'rev-parse',
        ...paths.map((path) => (path === '.' ? 'HEAD:' : `HEAD:${path}`)),
      ],
      { cwd: root, env },
    ),
    exec(
      [
        'git',
        'status',
        '--porcelain',
        '--',
        ...paths,
        ...(outDir === undefined ? [] : [`:(exclude)${outDir}`]),
      ],
      {
        cwd: root,
        env,
      },
    ),
  ]);
  if (trees.code !== 0 || status.code !== 0)
    throw new Error(
      `git cannot tell the code's version of ${paths.join(', ')} in ${root}: ${trees.stderr.trim()}${status.stderr.trim()}`,
    );
  return {
    key: trees.stdout.trim().split('\n').join(','),
    dirty: status.stdout.trim() !== '',
  };
}

/** Keeps the answer whole: written beside, then renamed. */
async function keep(file: string, key: string, answer: unknown): Promise<void> {
  const partial = `${file}.partial`;
  try {
    await writeFile(
      partial,
      JSON.stringify({ format: FORMAT, code: key, answer }),
    );
    await rename(partial, file);
  } finally {
    await rm(partial, { force: true });
  }
}

/** Refuses an answer that JSON would not give back as it is. */
function plainJson(answer: unknown): unknown {
  const text = JSON.stringify(answer) as string | undefined;
  if (text === undefined || !Bun.deepEquals(JSON.parse(text), answer))
    throw new Error(
      `kept() keeps plain JSON only; the build answered ${String(text)}`,
    );
  return answer;
}

export interface KeptRequest<T> {
  /** The folder kept fixtures live in. */
  readonly dir: string;
  readonly slug: string;
  readonly name: string;
  readonly rebuild: boolean;
  readonly code: () => Promise<CodeKey>;
  readonly build: (dir: string) => Promise<T>;
  readonly log: (line: string) => void;
}

export interface KeptFiles {
  readonly answer: string;
  readonly state: string;
}

export interface CodeKey {
  /** The tree ids of the key paths at HEAD. */
  readonly key: string;
  readonly dirty: boolean;
}
