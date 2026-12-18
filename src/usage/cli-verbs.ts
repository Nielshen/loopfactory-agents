/**
 * The `loopfactory` verbs a shell command runs. Heredoc bodies and quoted
 * strings are dropped first, so a verb named in a commit message, a PR body
 * or a here-document is not counted; only listed verbs are returned, so no
 * word of the command text is ever stored.
 */

/**
 * The verbs of `bin/loopfactory` that are counted: those `src/cli.ts`
 * dispatches and those docs/plan/layout.md (section 3) names for later steps.
 */
export const VERBS: ReadonlySet<string> = new Set([
  'acceptance',
  'architecture',
  'blast-radius',
  'check',
  'context',
  'eval',
  'handoff',
  'issues',
  'lessons',
  'machine',
  'metrics',
  'moved-only',
  'mutate',
  'new-app',
  'placement',
  'plan',
  'ratchet',
  'red',
  'release',
  'review',
  'review-external',
  'rulesets',
  'slot',
  'stack',
  'step-down-fix',
  'stubs',
  'sweep',
  'unslop',
  'usage',
  'worktree',
]);

/**
 * The value of a script in the scripts map that runs the CLI without a verb
 * (`"loopfactory": "bun bin/loopfactory"`): the verb follows the script name.
 */
export const CLI_SCRIPT = '*';

const SEGMENT_SPLIT = /&&|\|\||[;|&\n()]/;
const HEREDOC_START = /<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/;
const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/g;
const ENV_ASSIGNMENT = /^[A-Za-z_]\w*=/;
const COMMAND_PREFIXES = new Set(['env', 'exec', 'time', 'command', 'nice']);
/** Options of a command prefix (`nice -n 10`, `env -u X`, `env -C dir`) that take a value. */
const PREFIX_VALUE_OPTIONS = new Set(['-n', '-u', '-C']);
/** Options of `bun` and `bun run` that take a value. */
const BUN_VALUE_OPTIONS = new Set(['--cwd', '--env-file', '--config', '-c']);
const RUNNERS = new Set(['bunx', 'npx', 'pnpx']);

/**
 * What a `package.json` script runs: its first verb, `CLI_SCRIPT` when it
 * runs the CLI without one, or undefined.
 */
export function scriptVerb(command: string): string | undefined {
  const [found] = cliVerbs(command);
  if (found !== undefined) return found;
  const [first = '', ...rest] = words(
    withoutHeredocs(command).replaceAll(QUOTED, "''"),
  );
  const [cli = '', ...after] =
    first === 'bun' ? withoutOptions(rest) : [first, ...rest];
  return isLoopfactory(cli) && after.length === 0 ? CLI_SCRIPT : undefined;
}

/**
 * The verbs of `command`: `loopfactory <verb>`, through `bunx`/`npx`,
 * `[bun] bin/loopfactory <verb>`, or `bun run <script>` when `scripts` maps
 * that script to a verb (or `bun run <script> <verb>` when it maps the
 * script to `CLI_SCRIPT`).
 */
export function cliVerbs(
  command: string,
  scripts: ReadonlyMap<string, string> = new Map(),
): string[] {
  const code = withoutHeredocs(command).replaceAll(QUOTED, "''");
  const verbs: string[] = [];
  for (const segment of code.split(SEGMENT_SPLIT)) {
    const verb = segmentVerb(words(segment), scripts);
    if (verb !== undefined) verbs.push(verb);
  }
  return verbs;
}

function withoutHeredocs(command: string): string {
  const kept: string[] = [];
  let delimiter: string | undefined;
  for (const line of command.split('\n')) {
    if (delimiter !== undefined) {
      if (line.trim() === delimiter) delimiter = undefined;
      continue;
    }
    kept.push(line);
    delimiter = HEREDOC_START.exec(line)?.[2];
  }
  return kept.join('\n');
}

function words(segment: string): string[] {
  const all = segment.trim().split(/\s+/);
  let index = 0;
  while (index < all.length) {
    const word = all[index] ?? '';
    if (ENV_ASSIGNMENT.test(word)) index += 1;
    else if (COMMAND_PREFIXES.has(word)) {
      index += 1;
      while ((all[index] ?? '').startsWith('-'))
        index += PREFIX_VALUE_OPTIONS.has(all[index] ?? '') ? 2 : 1;
    } else break;
  }
  return all.slice(index);
}

function segmentVerb(
  tokens: readonly string[],
  scripts: ReadonlyMap<string, string>,
): string | undefined {
  const [first = '', ...rest] = tokens;
  if (isLoopfactory(first)) return verb(rest[0]);
  if (RUNNERS.has(first) && isLoopfactory(rest[0] ?? '')) return verb(rest[1]);
  if (first !== 'bun') return undefined;
  const [second = '', ...more] = withoutOptions(rest);
  if (isLoopfactory(second)) return verb(more[0]);
  if (second !== 'run') return undefined;
  const [script = '', next] = withoutOptions(more);
  const mapped = scripts.get(script);
  return mapped === CLI_SCRIPT ? verb(next) : mapped;
}

function withoutOptions(tokens: readonly string[]): readonly string[] {
  let index = 0;
  while ((tokens[index] ?? '').startsWith('-'))
    index += BUN_VALUE_OPTIONS.has(tokens[index] ?? '') ? 2 : 1;
  return tokens.slice(index);
}

function isLoopfactory(word: string): boolean {
  return (
    word === 'loopfactory' ||
    /^loopfactory@[\w.-]+$/.test(word) ||
    /^@nielshen\/loopfactory(?:@[\w.-]+)?$/.test(word) ||
    word === 'bin/loopfactory' ||
    word.endsWith('/bin/loopfactory')
  );
}

function verb(word: string | undefined): string | undefined {
  return word !== undefined && VERBS.has(word) ? word : undefined;
}
