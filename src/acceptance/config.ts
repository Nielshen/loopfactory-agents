/**
 * The `acceptance` section of `harness.config.ts`:
 *
 *   acceptance: {
 *     limitMs: 120_000,            // a test's default time limit
 *     outDir: 'tmp/acceptance',    // videos, logs and kept fixtures, relative to the repo
 *     keyPaths: ['src'],           // the code kept fixtures depend on (default: the whole tree)
 *     projects: {
 *       app: { adapter: 'web', start: ['bun', 'run', 'dev', '--port', '{port}'],
 *              url: 'http://127.0.0.1:{port}/', ready: '#app[data-ready]' },
 *     },
 *   }
 *
 * Each project names its adapter; the adapter checks the rest of its entry.
 */
import { isRecord } from '../check/shared.ts';

export const DEFAULT_LIMIT_MS = 120_000;
const DEFAULT_OUT_DIR = 'tmp/acceptance';
const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** The section, checked; undefined gives the defaults and no projects. */
export function parseAcceptanceSection(value: unknown): AcceptanceConfig {
  if (value === undefined)
    return {
      limitMs: DEFAULT_LIMIT_MS,
      outDir: DEFAULT_OUT_DIR,
      keyPaths: ['.'],
      projects: new Map(),
    };
  if (!isRecord(value)) throw configError('acceptance', 'an object');
  const {
    limitMs = DEFAULT_LIMIT_MS,
    outDir = DEFAULT_OUT_DIR,
    keyPaths = ['.'],
    projects = {},
  } = value;
  if (typeof limitMs !== 'number' || !Number.isInteger(limitMs) || limitMs <= 0)
    throw configError('acceptance.limitMs', 'a whole number of milliseconds');
  if (!insideRepo(outDir) || outDir === '.')
    throw configError('acceptance.outDir', 'a folder inside the repo');
  if (
    !Array.isArray(keyPaths) ||
    keyPaths.length === 0 ||
    !keyPaths.every(insideRepo)
  )
    throw configError('acceptance.keyPaths', 'a list of repo paths');
  if (!isRecord(projects))
    throw configError('acceptance.projects', 'an object of projects');
  const parsed = new Map<string, ProjectEntry>();
  for (const [name, entry] of Object.entries(projects)) {
    if (!NAME.test(name))
      throw configError(`acceptance.projects.${name}`, 'a lowercase name');
    if (!isRecord(entry) || typeof entry.adapter !== 'string')
      throw configError(
        `acceptance.projects.${name}`,
        'an object with an adapter',
      );
    parsed.set(name, { adapter: entry.adapter, settings: entry });
  }
  return {
    limitMs,
    outDir,
    keyPaths: keyPaths.map(String),
    projects: parsed,
  };
}

/** A repo-relative path that stays inside the repo: not absolute, no `..` segment. */
function insideRepo(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path !== '' &&
    !path.startsWith('/') &&
    !path.split(/[\\/]/).includes('..')
  );
}

function configError(key: string, expected: string): Error {
  return new Error(`harness.config.ts: ${key} must be ${expected}`);
}

export interface AcceptanceConfig {
  readonly limitMs: number;
  readonly outDir: string;
  readonly keyPaths: readonly string[];
  readonly projects: ReadonlyMap<string, ProjectEntry>;
}

interface ProjectEntry {
  readonly adapter: string;
  /** The whole entry; the adapter reads its own keys. */
  readonly settings: Readonly<Record<string, unknown>>;
}
