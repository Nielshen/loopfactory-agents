/**
 * Copies of files in a temporary directory, for a scan of what the scanner
 * cannot reach in place: a staged version, or a file whose name it skips.
 * `gitleaks dir` takes every name that holds `.gz`, `.zip`, `.br`, `.tar` and
 * the like for an archive and does not read it, `app.browser.ts` and
 * `x.target.ts` included; a copy has `_` for that dot. Two names that are one
 * on this disk (`A.ts` and `a.ts` on a Mac) go to separate directories.
 */
import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const ARCHIVE_NAME =
  /\.(?=(?:7z|br|bz2|gz|lz|mz|rar|s2|sz|tar|xz|zip|zst|zz)[^/]*$)/gi;
/** The exit code a shell gives for each signal. */
const SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;

/** Whether the scanner leaves a file out because of its name. */
export function isSkippedByName(path: string): boolean {
  return path.search(ARCHIVE_NAME) !== -1;
}

/**
 * Runs `use` with a place for copies and removes them after it, also when a
 * signal ends the process: they can hold a secret in plain text.
 */
export async function withCopies<T>(
  use: (copies: Copies) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'loopfactory-staged-'));
  const remove = (): void => {
    rmSync(dir, { recursive: true, force: true });
  };
  const handlers = Object.entries(SIGNALS).map(([signal, code]) => {
    const stop = (): void => {
      remove();
      process.exit(code);
    };
    process.once(signal, stop);
    return () => process.off(signal, stop);
  });
  try {
    return await use(new Copies(dir));
  } finally {
    // The handlers go last: a signal during the removal would leave copies.
    remove();
    for (const off of handlers) off();
  }
}

/** The copies, in one directory or, for names that fall together, in more. */
export class Copies {
  readonly dir: string;
  readonly places: Place[] = [];

  constructor(dir: string) {
    this.dir = dir;
  }

  async add(path: string, content: Uint8Array): Promise<void> {
    const name = path.replaceAll(ARCHIVE_NAME, '_');
    for (let index = 0; ; index += 1) {
      const place = this.places[index] ?? {
        dir: join(this.dir, String(index)),
        paths: new Map<string, string>(),
      };
      const isNew = index === this.places.length;
      if (isNew) this.places.push(place);
      const target = join(place.dir, name);
      try {
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content, { flag: 'wx' });
      } catch (error) {
        if (isNew || !isTaken(error)) throw error;
        continue;
      }
      place.paths.set(name, path);
      return;
    }
  }
}

/** The name is there already, as a file or as a directory. */
function isTaken(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    ['EEXIST', 'ENOTDIR', 'EISDIR'].includes(String(error.code))
  );
}

interface Place {
  readonly dir: string;
  /** The path in the repo by the name of its copy. */
  readonly paths: Map<string, string>;
}
