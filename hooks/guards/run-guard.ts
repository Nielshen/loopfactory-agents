/**
 * The run guard: a `Bash` command that would download a package without an
 * exact version and run it is refused, and the answer names the command that
 * works. `bunx tsc` where TypeScript is not installed runs whatever the
 * registry serves at that moment, with the rights of the session.
 *
 * It holds `bunx`, `bun x`, `npx`, `npm exec`, `pnpm dlx`, `pnpx`,
 * `yarn dlx`, `deno run npm:…`, `uvx`, `uv tool run`, `pipx run`,
 * `go run …@…`, and a download that goes straight into a shell or an
 * interpreter. Three things let a run pass:
 *  - an exact version (`x@1.2.3`, a full commit),
 *  - an option that forbids the download (`--no-install`, `--offline`),
 *  - for bunx and npx without a version: the tool is there already. Both look
 *    for `node_modules/.bin/<name>` and `node_modules/<package>` from the
 *    working directory upwards and then for a program on the PATH (npx only
 *    for npm's own), so the guard looks in the same places. A version range
 *    or a tag makes bunx ask the registry even beside an installed copy.
 *
 * The working directory is the session's, moved by each `cd` of the line
 * (in a subshell only there). A false alarm costs more than a rare miss, so
 * what the guard cannot know passes: a directory or a package name out of an
 * unknown variable, an install earlier in the same line, a line it cannot
 * read, a script that calls a runner itself. It decides `deny`, not `ask`:
 * there is always a command that works, and nobody has to be asked for it.
 *
 * It runs inside the secret guard's process, so it costs no start of its
 * own. A guardrail against a slip, no boundary against intent.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { readShell, unquote } from './shell-lines.ts';
import type { Stage } from './shell-lines.ts';

const MAX_COMMAND = 16 * 1024;
/** `sh -c` inside `sh -c`: deeper than this is not read. */
const MAX_DEPTH = 3;
const SHELL = /^(?:ba|z|da|k)?sh$/;
const INTERPRETER = /^(?:python\d*(?:\.\d+)?|node|bun|deno|ruby|perl|php)$/;
const FETCH = /^(?:curl|wget)$/;
const KEYWORD = /^(?:if|then|elif|else|while|until|do|!|\{)$/;
const WRAPPER = /^(?:sudo|command|exec|nohup|time|env|nice|xargs)$/;
const ASSIGNMENT = /^(\w+)=(.*)$/s;
const INSTALL = /^(?:install|i|ci|add)$/;
/** An exact npm version or a full commit at the end of a package name. */
const EXACT =
  /@v?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?(?:\/.*)?$|[#@][0-9a-f]{40}$|^https?:.*[0-9a-f]{40}/;
const EXACT_PYTHON = /(?:==|@)v?\d+(?:\.\w+)+$|@[0-9a-f]{40}$/;
const EXACT_GO = /@(?:v\d+\.\d+\.\d+\S*|[0-9a-f]{7,40})$/;
/** A release or a commit in the path of a URL, after the host. */
const EXACT_URL = /^https?:\/\/[^/]+\/.*(?:\bv?\d+\.\d+\.\d+|[0-9a-f]{40})/;
const LOCAL = /^(?:[./~]|file:)/;

/** Options of a runner that take the next word as their value. */
const VALUES: Readonly<Record<string, RegExp>> = {
  npm: /^(?:-w|--workspace|--prefix|--registry|--cache|--userconfig|-c|--call)$/,
  python:
    /^(?:-p|-w|-i|-f|-c|--(?:python|with|with-editable|with-requirements|index|default-index|index-url|extra-index-url|find-links|constraints|cache-dir|directory|project|config-file|pip-args))$/,
  none: /^$/,
};
const NO_DOWNLOAD = /^--(?:no|no-install|offline)$/;

/** The answer to a tool call that would run an unpinned download; undefined to let it run. */
export function heldRun(
  input: unknown,
  env: Env = process.env,
): Deny | undefined {
  try {
    if (!isRecord(input) || input.hook_event_name !== 'PreToolUse')
      return undefined;
    if (input.tool_name !== 'Bash' || !isRecord(input.tool_input))
      return undefined;
    const { command } = input.tool_input;
    if (typeof command !== 'string') return undefined;
    const cwd = typeof input.cwd === 'string' ? input.cwd : undefined;
    const reason = unpinnedRun(command, cwd, env);
    return reason === undefined
      ? undefined
      : {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: `Run guard: ${reason}`,
          },
        };
  } catch {
    return undefined;
  }
}

/** Why a command line is held, with the way that works. */
export function unpinnedRun(
  line: string,
  cwd: string | undefined,
  env: Env,
): string | undefined {
  return readLine(line, {
    env,
    variables: new Map(),
    dirs: new Map([[0, cwd]]),
    installs: false,
    depth: 0,
  });
}

function readLine(line: string, state: State): string | undefined {
  const { pipelines, complete } = readShell(line, { limit: MAX_COMMAND });
  if (!complete) return undefined;
  for (const [index, pipeline] of pipelines.entries()) {
    const piped = pipedIntoShell(pipelines, index);
    if (piped !== undefined) return piped;
    for (const stage of pipeline) {
      const held = readStage(stage, state);
      if (held !== undefined) return held;
    }
  }
  return undefined;
}

function readStage(stage: Stage, state: State): string | undefined {
  const words = commandOf(stage, state);
  const [name = '', ...rest] = words;
  const dir = directory(stage, state);
  if (name === 'cd' || name === 'pushd') {
    const target = expand(rest.find((word) => word !== '--') ?? '~', state);
    state.dirs.set(
      stage.subshell.id,
      target === undefined || target === '-' ? undefined : within(dir, target),
    );
    return undefined;
  }
  if (bringsModules(name, rest)) state.installs = true;
  const inner = innerLine(name, rest, stage);
  if (inner !== undefined)
    return state.depth === MAX_DEPTH
      ? undefined
      : readLine(inner, {
          ...state,
          depth: state.depth + 1,
          dirs: new Map([[0, dir]]),
        });
  const run = runOf(name, rest);
  if (run === undefined || run.offline) return undefined;
  for (const written of run.packages) {
    const wanted = expand(written, state);
    if (wanted === undefined || LOCAL.test(wanted)) continue;
    if (run.exact.test(wanted)) continue;
    if (run.present(wanted, { ...state, dir: run.dir(dir, state) })) continue;
    return run.answer(wanted, run.program ?? wanted);
  }
  return undefined;
}

/** The line that `sh -c`, `eval` or a heredoc gives a shell to run. */
function innerLine(
  name: string,
  rest: readonly string[],
  stage: Stage,
): string | undefined {
  if (name === 'eval') return rest.join(' ');
  if (!SHELL.test(name)) return undefined;
  const flag = rest.findIndex((word) => /^-\w*c$/.test(word));
  if (flag !== -1) return rest[flag + 1];
  return stage.heredocs[0]?.body;
}

/** A download piped into a shell (`curl … | sh`) or given to one as text (`sh -c "$(curl …)"`, `bash <(curl …)`). */
function pipedIntoShell(
  pipelines: ShellPipelines,
  index: number,
): string | undefined {
  const pipeline = pipelines[index] ?? [];
  const commands = pipeline.map((stage) => plainWords(stage));
  const fetched = commands.findIndex(isFetch);
  if (
    fetched !== -1 &&
    commands.slice(fetched + 1).some((words) => runsStdin(words))
  )
    return UNREAD_SCRIPT;
  const last = pipeline.at(-1);
  if (last === undefined) return undefined;
  const inside = (at: number): boolean =>
    isWithin(pipelines[at]?.[0], last.subshell.id);
  const [name = '', ...rest] = commands.at(-1) ?? [];
  if (rest.at(-1) === '<') {
    const reads =
      (SHELL.test(name) && rest.every((word) => word === '<')) ||
      /^(?:source|\.)$/.test(name);
    return reads && inside(index + 1) && fetches(pipelines[index + 1])
      ? UNREAD_SCRIPT
      : undefined;
  }
  const flag = rest.findIndex((word) => /^-\w*c$/.test(word));
  let runsText: string | undefined;
  if (name === 'eval') runsText = rest[0];
  else if (SHELL.test(name) && flag !== -1) runsText = rest[flag + 1];
  if (runsText?.startsWith('$()') !== true) return undefined;
  for (let at = index - 1; at >= 0 && inside(at); at -= 1)
    if (fetches(pipelines[at])) return UNREAD_SCRIPT;
  return undefined;
}

/** Whether a command runs in a subshell opened directly or deeper inside `id`. */
function isWithin(stage: Stage | undefined, id: number): boolean {
  let shell = stage?.subshell.around;
  while (shell !== undefined && shell.id !== id) shell = shell.around;
  return shell !== undefined;
}

function fetches(pipeline: readonly Stage[] | undefined): boolean {
  return pipeline?.some((stage) => isFetch(plainWords(stage))) === true;
}

/** A `curl` or `wget` call, unless its URL names a release or a commit. */
function isFetch(words: readonly string[]): boolean {
  return (
    FETCH.test(words[0] ?? '') && !words.some((word) => EXACT_URL.test(word))
  );
}

function plainWords(stage: Stage): string[] {
  return commandOf(stage, {
    env: {},
    variables: new Map(),
    dirs: new Map(),
    installs: false,
    depth: 0,
  });
}

/** The words of a command behind assignments, keywords and wrappers; assignments are kept in mind. */
function commandOf(stage: Stage, state: State): string[] {
  const words = stage.words.map(unquote);
  let index = 0;
  for (; index < words.length; index += 1) {
    const word = words[index] ?? '';
    const [, name, value = ''] = ASSIGNMENT.exec(word) ?? [];
    if (name !== undefined) {
      state.variables.set(name, expand(value, state));
    } else if (basename(word) === 'timeout') {
      while (words[index + 1]?.startsWith('-') === true) index += 1;
      index += 1;
    } else if (WRAPPER.test(basename(word))) {
      while (words[index + 1]?.startsWith('-') === true) index += 1;
    } else if (!KEYWORD.test(word) && word !== 'export') break;
  }
  const found = words.slice(index);
  const [name = '', script = '', next = ''] = found;
  // `bash heavy.sh bunx tsc`: a script that is given a runner's command.
  if (SHELL.test(basename(name)) && /^[^-]/.test(script) && isRunner(next))
    return [basename(next), ...found.slice(3)];
  return [basename(name), ...found.slice(1)];
}

function isRunner(word: string): boolean {
  return /^(?:bunx|npx|pnpx|uvx)$/.test(basename(word));
}

/** Whether a shell or an interpreter runs what it reads from the pipe. */
function runsStdin([name = '', ...rest]: readonly string[]): boolean {
  if (INTERPRETER.test(name)) return rest.length === 0 || rest[0] === '-';
  if (!SHELL.test(name) || rest.some((word) => /^-\w*[cn]\w*$/.test(word)))
    return false;
  if (rest.some((word) => /^-\w*s$/.test(word))) return true;
  const operand = rest.find((word) => !word.startsWith('-'));
  return operand === undefined || operand === '/dev/stdin';
}

/** What a command would fetch and run, when it is a package runner. */
function runOf(name: string, rest: readonly string[]): Run | undefined {
  if (name === 'bunx' || name === 'npx' || name === 'pnpx' || name === 'uvx')
    return packageRun(name, name, [], rest);
  if (name === 'uv')
    return rest[0] === 'tool' && rest[1] === 'run'
      ? packageRun('uvx', 'uv tool run', [], rest.slice(2))
      : undefined;
  if (!/^(?:bun|npm|pnpm|yarn|pipx|deno|go)$/.test(name)) return undefined;
  let at = 0;
  while (rest[at]?.startsWith('-') === true)
    at += /^(?:--cwd|--prefix|-C|--dir)$/.test(rest[at] ?? '') ? 2 : 1;
  const command = `${name} ${rest[at] ?? ''}`;
  const runner = SUBCOMMANDS[command];
  return runner === undefined
    ? undefined
    : packageRun(runner, command, rest.slice(0, at), rest.slice(at + 1));
}

function packageRun(
  runner: Runner,
  command: string,
  before: readonly string[],
  rest: readonly string[],
): Run {
  const python = runner === 'uvx' || runner === 'pipx';
  const values =
    (python ? VALUES.python : runner === 'npx' ? VALUES.npm : VALUES.none) ??
    /^$/;
  const named = python ? /^--(?:from|spec)$/ : /^(?:-p|--package)$/;
  const packages: string[] = [];
  let program: string | undefined;
  let offline = false;
  for (let index = 0; index < rest.length; index += 1) {
    const word = rest[index] ?? '';
    if (word === '--') {
      program = rest[index + 1];
      break;
    }
    if (!word.startsWith('-')) {
      program = word;
      break;
    }
    const [flag = '', ...value] = word.split('=');
    if (NO_DOWNLOAD.test(word)) offline = true;
    else if (named.test(flag) && runner !== 'go' && runner !== 'deno') {
      if (value.length > 0) packages.push(value.join('='));
      else {
        index += 1;
        packages.push(rest[index] ?? '');
      }
    } else if (values.test(word)) index += 1;
  }
  if (
    packages.length === 0 &&
    program !== undefined &&
    fetched(runner, program)
  )
    packages.push(program);
  return {
    packages,
    program,
    offline,
    exact: python ? EXACT_PYTHON : runner === 'go' ? EXACT_GO : EXACT,
    dir: (dir, state) => movedBy(before, dir, state),
    present: (wanted, place) => isPresent(runner, wanted, program, place),
    answer: (wanted, tool) => answerFor(runner, command, wanted, tool),
  };
}

/** Whether a program's name can stand for a download: `deno` and `go` also run local files. */
function fetched(runner: Runner, program: string): boolean {
  if (runner === 'deno') return /^(?:npm|jsr):/.test(program);
  return runner !== 'go' || program.includes('@');
}

/** The directory an option before the subcommand moves to (`bun --cwd web x …`). */
function movedBy(
  options: readonly string[],
  dir: string | undefined,
  state: State,
): string | undefined {
  const at = options.findIndex((word) =>
    /^(?:--cwd|--prefix|-C|--dir)(?:=|$)/.test(word),
  );
  if (at === -1) return dir;
  const word = options[at] ?? '';
  const target = word.includes('=')
    ? word.slice(word.indexOf('=') + 1)
    : (options[at + 1] ?? '');
  const known = expand(target, state);
  return known === undefined ? undefined : within(dir, known);
}

/** Whether the runner finds the tool on this machine and downloads nothing. */
function isPresent(
  runner: Runner,
  wanted: string,
  program: string | undefined,
  place: State & { readonly dir: string | undefined },
): boolean {
  if (runner === 'uvx')
    return !/[@=]/.test(wanted) && existsSync(join(uvTools(place.env), wanted));
  if (runner !== 'bunx' && runner !== 'npx') return false;
  const [, name = '', range] = /^(@?[^@]+)(?:@(.*))?$/.exec(wanted) ?? [];
  if (range !== undefined && runner === 'bunx') return false;
  // The directory is not known, or an install before this command fills it.
  if (place.dir === undefined || (place.installs && range === undefined))
    return true;
  const bins = [name, program ?? name].map((tool) => basename(tool));
  for (let dir = place.dir; ; dir = dirname(dir)) {
    const modules = join(dir, 'node_modules');
    if (range === undefined) {
      if (bins.some((bin) => existsSync(join(modules, '.bin', bin))))
        return true;
      if (existsSync(join(modules, name, 'package.json'))) return true;
    } else if (satisfies(join(modules, name, 'package.json'), range))
      return true;
    if (dirname(dir) === dir) break;
  }
  if (range !== undefined) return false;
  const PATH = expand('$PATH', place);
  if (PATH === undefined) return true;
  return bins.some((bin) => {
    const found = Bun.which(bin, { PATH });
    return (
      found !== null &&
      (runner === 'bunx' || realpathSync(found).includes('/node_modules/'))
    );
  });
}

function satisfies(manifest: string, range: string): boolean {
  if (!existsSync(manifest) || !/\d/.test(range)) return false;
  const found: unknown = JSON.parse(readFileSync(manifest, 'utf8'));
  return (
    isRecord(found) &&
    typeof found.version === 'string' &&
    Bun.semver.satisfies(found.version, range)
  );
}

function uvTools(env: Env): string {
  const data = env.XDG_DATA_HOME ?? join(homeOf(env), '.local', 'share');
  return env.UV_TOOL_DIR ?? join(data, 'uv', 'tools');
}

const UNREAD_SCRIPT =
  'this runs a script straight from the network that nobody has read. Download it to a file, read it or compare its checksum, and run that file; or take it from a URL that names a release or a commit.';

function answerFor(
  runner: Runner,
  command: string,
  wanted: string,
  tool: string,
): string {
  const name = wanted.replace(/(?<=.)(?:@|==|[<>~!]=?).*$/s, '');
  const start = `\`${command} ${wanted}\` would download a package without an exact version and run it.`;
  const bin = tool === wanted ? name : tool;
  const exact = `name the exact version: \`${command} ${name}@<x.y.z>\``;
  const own = `${start} Run the project's own copy`;
  const installed = `${own}: \`${command} --no-install ${bin}\` (first \`bun install --frozen-lockfile\`, or the project's own install command, where node_modules is missing). If the project does not have it, add it as a pinned dependency or ${exact}.`;
  const answers = {
    bunx: installed,
    npx: installed,
    pnpx: `${own}: \`pnpm exec ${bin}\`, or ${exact}.`,
    yarn: `${own}: \`yarn exec ${bin}\`, or ${exact}.`,
    uvx: `${start} Instead, ${exact}.`,
    deno: `${start} Instead, ${exact}.`,
    pipx: `${start} Instead, name the exact version: \`pipx run --spec ${name}==<x.y.z> ${bin}\`.`,
    go: `${start} Instead, name the exact version: \`go run ${name}@v<x.y.z>\`, or leave it out to take the one in go.mod.`,
  } satisfies Record<Runner, string>;
  return answers[runner];
}

/** An install, or a copy or link of node_modules, before a runner in the same line. */
function bringsModules(name: string, rest: readonly string[]): boolean {
  if (/^(?:bun|npm|pnpm|yarn)$/.test(name))
    return (
      rest.some((word) => INSTALL.test(word)) ||
      (name === 'yarn' && rest.length === 0)
    );
  return (
    /^(?:cp|ln|rsync|mv)$/.test(name) &&
    rest.some((word) => word.includes('node_modules'))
  );
}

/** Where a command runs: its own subshell's directory, else that of the one around it. */
function directory(stage: Stage, state: State): string | undefined {
  let shell: Stage['subshell'] | undefined = stage.subshell;
  while (shell !== undefined && !state.dirs.has(shell.id)) shell = shell.around;
  return state.dirs.get(shell?.id ?? 0);
}

function within(dir: string | undefined, target: string): string | undefined {
  if (target.startsWith('/')) return target;
  return dir === undefined ? undefined : resolve(dir, target);
}

/** A word with its variables filled in; undefined when one is not known or a command makes it. */
function expand(word: string, state: State): string | undefined {
  const missing: string[] = [];
  const text = word
    .replace(/^~(?=\/|$)/, homeOf(state.env))
    .replace(
      /\$(?:(\w+)|\{(\w+)\}|)/g,
      (_, plain?: string, braced?: string) => {
        const name = plain ?? braced ?? '';
        const value = state.variables.has(name)
          ? state.variables.get(name)
          : state.env[name];
        if (value === undefined) missing.push(name);
        return value ?? '';
      },
    );
  return missing.length === 0 ? text : undefined;
}

function homeOf(env: Env): string {
  return env.HOME ?? homedir();
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const SUBCOMMANDS: Readonly<Record<string, Runner>> = {
  'bun x': 'bunx',
  'npm exec': 'npx',
  'npm x': 'npx',
  'pnpm dlx': 'pnpx',
  'yarn dlx': 'yarn',
  'pipx run': 'pipx',
  'deno run': 'deno',
  'go run': 'go',
};

type Runner = 'bunx' | 'npx' | 'pnpx' | 'yarn' | 'uvx' | 'pipx' | 'deno' | 'go';

type ShellPipelines = readonly (readonly Stage[])[];

/** One call of a package runner. */
interface Run {
  /** The packages it names, as written. */
  readonly packages: readonly string[];
  readonly program: string | undefined;
  readonly offline: boolean;
  readonly exact: RegExp;
  readonly dir: (dir: string | undefined, state: State) => string | undefined;
  readonly present: (
    wanted: string,
    place: State & { readonly dir: string | undefined },
  ) => boolean;
  readonly answer: (wanted: string, tool: string) => string;
}

/** What the line has done up to a command. */
interface State {
  readonly env: Env;
  /** The variables the line sets; undefined for a value the guard cannot know. */
  readonly variables: Map<string, string | undefined>;
  /** The working directory by subshell, 0 for the line itself; undefined when not known. */
  readonly dirs: Map<number, string | undefined>;
  installs: boolean;
  readonly depth: number;
}

type Env = Readonly<Record<string, string | undefined>>;

interface Deny {
  readonly hookSpecificOutput: {
    readonly hookEventName: 'PreToolUse';
    readonly permissionDecision: 'deny';
    readonly permissionDecisionReason: string;
  };
}
