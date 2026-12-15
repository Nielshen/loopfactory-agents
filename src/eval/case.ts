/**
 * The portable case core (docs/plan/evals.md, section 9.6): `case.yaml`, `prompt.md`,
 * `fixture.sh` and `checks/*.ts` in `evals/cases/<name>/`. Nothing here
 * depends on a runner; the runner config is generated from it.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord } from '../check/shared.ts';
import { CASES_DIR } from './targets.ts';

const TAG = /^(?:(?:skill|agent|verb|lesson):[a-z0-9][a-z0-9-]*|insurance)$/;
const DEFAULT_TIMEOUT_SECONDS = 600;

/** Reads and validates one case; throws with every problem found. */
export async function readCase(root: string, name: string): Promise<EvalCase> {
  const dir = join(root, CASES_DIR, name);
  const raw: unknown = Bun.YAML.parse(
    await Bun.file(join(dir, 'case.yaml')).text(),
  );
  const checks = (await readdir(join(dir, 'checks')).catch(() => []))
    .filter((file) => file.endsWith('.ts'))
    .toSorted()
    .map((file) => ({
      name: file.slice(0, -'.ts'.length),
      path: join(dir, 'checks', file),
    }));
  const parsed = parseCase(raw, name, checks);
  for (const file of ['prompt.md', 'fixture.sh'])
    if (!(await Bun.file(join(dir, file)).exists()))
      parsed.problems.push(`${file} is missing`);
  if (parsed.problems.length > 0 || parsed.value === undefined)
    throw new Error(`case ${name}: ${parsed.problems.join('; ')}`);
  return parsed.value;
}

/** Validates the parsed `case.yaml` of the case in directory `name`. */
export function parseCase(
  raw: unknown,
  name: string,
  checks: readonly CaseCheck[],
): { value: EvalCase | undefined; problems: string[] } {
  const problems: string[] = [];
  if (!isRecord(raw))
    return { value: undefined, problems: ['case.yaml is not a mapping'] };
  const known = [
    'name',
    'tags',
    'max_turns',
    'allowed_tools',
    'timeout_seconds',
    'path',
  ];
  for (const key of Object.keys(raw))
    if (!known.includes(key)) problems.push(`unknown key ${key}`);
  if (raw.name !== name) problems.push(`name must be ${name}`);
  const tags = stringList(raw.tags);
  if (tags === undefined || tags.length === 0)
    problems.push('tags must be a non-empty list of strings');
  for (const tag of tags ?? [])
    if (!TAG.test(tag))
      problems.push(
        `tag ${tag} is not skill:, agent:, verb:, lesson: or insurance`,
      );
  const tools = stringList(raw.allowed_tools);
  if (tools === undefined || tools.length === 0)
    problems.push('allowed_tools must be a non-empty list of strings');
  const maxTurns = raw.max_turns;
  if (
    typeof maxTurns !== 'number' ||
    !Number.isInteger(maxTurns) ||
    maxTurns < 1
  )
    problems.push('max_turns must be a positive integer');
  const timeout = raw.timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS;
  if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1)
    problems.push('timeout_seconds must be a positive integer');
  const path = stringList(raw.path ?? []);
  if (path === undefined || !path.every(isWorkspaceDir))
    problems.push(
      'path must be a list of directories below the case folder, without . or ..',
    );
  if (checks.length === 0) problems.push('checks/ holds no .ts check');
  if (
    problems.length > 0 ||
    tags === undefined ||
    tools === undefined ||
    path === undefined ||
    typeof maxTurns !== 'number' ||
    typeof timeout !== 'number'
  )
    return { value: undefined, problems };
  return {
    value: {
      name,
      tags,
      targets: tags.filter(
        (tag) => tag.startsWith('skill:') || tag.startsWith('agent:'),
      ),
      maxTurns,
      allowedTools: tools,
      timeoutSeconds: timeout,
      path,
      checks,
    },
    problems,
  };
}

/**
 * A directory below the case's folder: relative, no `.` or `..` step (so
 * never the folder itself or outside it), no empty step, no `:`.
 */
function isWorkspaceDir(dir: string): boolean {
  return (
    !dir.includes(':') &&
    dir.split('/').every((step) => step !== '' && step !== '.' && step !== '..')
  );
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const strings = value.filter((item) => typeof item === 'string');
  return strings.length === value.length ? strings : undefined;
}

export interface EvalCase {
  readonly name: string;
  readonly tags: readonly string[];
  /** The `skill:` and `agent:` tags: the text whose change this case guards. */
  readonly targets: readonly string[];
  readonly maxTurns: number;
  readonly allowedTools: readonly string[];
  readonly timeoutSeconds: number;
  /**
   * Directories of the case (relative to its folder) put first on the
   * agent's `PATH` as absolute paths, for its stub commands (a stub `gh`).
   * Absolute, so a `cd` out of the workspace keeps them.
   */
  readonly path: readonly string[];
  readonly checks: readonly CaseCheck[];
}

export interface CaseCheck {
  readonly name: string;
  /** Absolute path of the check script. */
  readonly path: string;
}
