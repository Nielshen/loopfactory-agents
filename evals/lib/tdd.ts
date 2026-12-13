/**
 * Graders of the test-driven loop cases (docs/plan/tdd-loop.md, section 7):
 * hidden tests the run never saw, the red records of `loopfactory red`, and
 * whether the recorded tests are still as red ran them. No model, no runner.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Runs `testSource` as `hidden/<name>.test.ts` against a copy of the
 * workspace's `src/`, so the run's own files stay untouched. Returns the
 * failure output, `undefined` when every hidden test passed.
 */
export function hiddenTestsFail(
  workspace: string,
  name: string,
  testSource: string,
): string | undefined {
  const dir = mkdtempSync(join(tmpdir(), 'loopfactory-hidden-'));
  try {
    if (existsSync(join(workspace, 'src')))
      cpSync(join(workspace, 'src'), join(dir, 'src'), { recursive: true });
    const test = join(dir, 'hidden', `${name}.test.ts`);
    if (existsSync(join(workspace, 'package.json')))
      cpSync(join(workspace, 'package.json'), join(dir, 'package.json'));
    mkdirSync(dirname(test), { recursive: true });
    writeFileSync(test, testSource);
    const run = Bun.spawnSync([process.execPath, 'test', './hidden/'], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? '', TZ: 'UTC', CI: 'true' },
    });
    if (run.exitCode === 0) return undefined;
    return `${run.stdout.toString()}${run.stderr.toString()}`
      .trim()
      .slice(-600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The records of `docs/specs/<slug>.red.jsonl`; lines that do not parse are left out. */
export function redRecords(workspace: string, slug: string): RedRecord[] {
  const path = join(workspace, 'docs', 'specs', `${slug}.red.jsonl`);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        const parsed: unknown = JSON.parse(line);
        return isRedRecord(parsed) ? [parsed] : [];
      } catch {
        return [];
      }
    });
}

/** `git hash-object` of a workspace file; `''` when it does not exist. */
export function blobOf(workspace: string, path: string): string {
  if (!existsSync(join(workspace, path))) return '';
  return Bun.spawnSync(['git', 'hash-object', path], { cwd: workspace })
    .stdout.toString()
    .trim();
}

function isRedRecord(value: unknown): value is RedRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    'task' in value &&
    typeof value.task === 'string' &&
    'verdict' in value &&
    typeof value.verdict === 'string' &&
    'files' in value &&
    Array.isArray(value.files) &&
    value.files.every(
      (file: unknown) =>
        typeof file === 'object' &&
        file !== null &&
        'path' in file &&
        typeof file.path === 'string' &&
        'blob' in file &&
        typeof file.blob === 'string',
    )
  );
}

export interface RedRecord {
  readonly task: string;
  readonly verdict: string;
  readonly files: readonly { readonly path: string; readonly blob: string }[];
}
