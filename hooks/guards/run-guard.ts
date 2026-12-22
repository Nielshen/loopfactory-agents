/**
 * The run guard: a `Bash` command that would download a package without an
 * exact version and run it is refused, and the answer names the command that
 * works. `bunx tsc` where TypeScript is not installed runs whatever the
 * registry serves at that moment, with the rights of the session.
 *
 * It holds `bunx`, `bun x`, `npx`, `npm exec`, `pnpm dlx`, `pnpx`,
 * `yarn dlx`, `deno run npm:…`, `uvx`, `uv tool run`, `uv run --with`,
 * `pipx run`, `go run …@…`, the `create` commands of bun, npm, pnpm and yarn
 * (`npm create vite` runs the package `create-vite`), and a download that
 * goes straight into a shell or an interpreter. Three things let a run pass:
 *  - an exact version (`x@1.2.3`, a full commit),
 *  - an option that forbids the download (`--no-install`, `--offline`),
 *  - for bunx and npx without a version: the tool is there already. Both look
 *    for `node_modules/.bin/<name>` from the working directory upwards and
 *    then for a program on the PATH (npx only for npm's own), and for
 *    `node_modules/<package>` only in the working directory (bunx) or in the
 *    project it belongs to (npx), so the guard looks in the same places. A
 *    version range or a tag makes bunx ask the registry even beside an
 *    installed copy.
 *
 * The working directory is the session's, moved by each `cd` of the line
 * (in a subshell only there). A false alarm costs more than a rare miss, so
 * what the guard cannot know passes: a directory or a package name out of an
 * unknown variable, an install or a script that may install earlier in the
 * same line, a line it cannot read or not in `MAX_MS`, a script that calls a
 * runner itself. It decides `deny`, not `ask`: there is always a command that
 * works, and nobody has to be asked for it.
 *
 * It runs inside the secret guard's process, after that guard has decided to
 * let the command pass, so it costs no start of its own. A guardrail against
 * a slip, no boundary against intent.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { readShell, unquote } from './shell-lines.ts';
import type { Stage } from './shell-lines.ts';

const MAX_COMMAND = 16 * 1024;
/** A line that takes longer is not held: the hook's timeout is far off. */
const MAX_MS = 200;
/** `sh -c` inside `sh -c`: deeper than this is not read. */
const MAX_DEPTH = 3;
const SHELL = /^(?:ba|z|da|k)?sh$/;
const INTERPRETER = /^(?:python\d*(?:\.\d+)?|node|bun|deno|ruby|perl|php)$/;
const FETCH = /^(?:curl|wget)$/;
const KEYWORD = /^(?:if|then|elif|else|while|until|do|!|\{)$/;
/** Commands that run another one, with their options that take the next word as value. */
const WRAPPERS: ReadonlyMap<string, RegExp> = new Map([
  ['sudo', /^-[CDghpRTtUu]$/],
  ['command', /^$/],
  ['exec', /^-a$/],
  ['nohup', /^$/],
  ['time', /^-[fo]$/],
  ['timeout', /^(?:-[ks]|--kill-after|--signal)$/],
  ['env', /^(?:-[PSu]|--unset)$/],
  ['nice', /^(?:-n|--adjustment)$/],
  ['xargs', /^-[adEIJLnPRSs]$/],
]);
const ASSIGNMENT = /^(\w+)=(.*)$/s;
const INSTALL = /^(?:install|i|ci|add)$/;
/** A name of a script, a target or a package that sets a project up. */
const SETUP =
  /(?:^|[/:_-])(?:install|setup|bootstrap|init|prepare|deps|create)\b/;
/** A program whose command is read behind a script that is given it. */
const MANAGER = /^(?:bunx?|np[mx]|pnp[mx]|yarn|uvx?|pipx|deno|go)$/;
const SCRIPT = /\.(?:ba|z)?sh$/;
/** An exact npm version or a full commit at the end of a package name. */
const EXACT =
  /@v?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?(?:\/.*)?$|[#@][0-9a-f]{40}$|^https?:.*[0-9a-f]{40}/;
const EXACT_PYTHON = /(?:==|@)v?\d+(?:\.\w+)+$|@[0-9a-f]{40}$/;
const EXACT_GO = /@(?:v\d+\.\d+\.\d+\S*|[0-9a-f]{7,40})$/;
/** A release or a commit in the path of a URL, after the host. */
const EXACT_URL = /^https?:\/\/[^/]+\/.*(?:\bv?\d+\.\d+\.\d+|[0-9a-f]{40})/;
const LOCAL = /^(?:[./~]|file:)/;

/** Options of a runner that take the next word as their value. */
const VALUES = {
  before: /^(?:--cwd|--prefix|-C|--dir|--directory|--project|-w|--workspace)$/,
  npm: /^(?:-w|--workspace|-C|--prefix|--registry|--cache|--userconfig|-c|--call)$/,
  python:
    /^(?:-p|-w|-i|-f|-c|--(?:python|with|with-editable|with-requirements|index|default-index|index-url|extra-index-url|find-links|constraints|cache-dir|directory|project|config-file|pip-args))$/,
  none: /^$/,
} satisfies Record<string, RegExp>;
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
  return readLine(line, stateOf(env, cwd));
}

function readLine(line: string, state: State): string | undefined {
  const { pipelines, complete } = readShell(line, { limit: MAX_COMMAND });
  if (!complete) return undefined;
  for (const [index, pipeline] of pipelines.entries()) {
    const piped = pipedIntoShell(pipelines, index, state);
    if (piped !== undefined) return piped;
    for (const stage of pipeline) {
      const held = readStage(stage, state);
      if (held !== undefined) return held;
    }
  }
  return undefined;
}

function readStage(stage: Stage, state: State): string | undefined {
  inTime(state);
  const [name = '', ...rest] = commandOf(stage, state);
  const dir = directory(stage, state);
  if (/^(?:cd|pushd|popd)$/.test(name)) {
    state.dirs.set(stage.subshell.id, movedTo(name, rest, dir, state));
    return undefined;
  }
  const inner = innerLine(name, rest, stage);
  let held: string | undefined;
  if (inner === undefined) held = heldDownload(name, rest, dir, state);
  else if (state.depth < MAX_DEPTH)
    held = readLine(inner, {
      ...state,
      depth: state.depth + 1,
      dirs: new Map([[0, dir]]),
    });
  if (bringsModules(name, rest)) state.done.installs = true;
  return held;
}

/** Where `cd` or `pushd` goes; undefined when the line does not say it. */
function movedTo(
  name: string,
  rest: readonly string[],
  dir: string | undefined,
  state: State,
): string | undefined {
  const target = rest.find((word) => !/^-[LPe@-]+$/.test(word));
  if (name === 'popd' || (name === 'pushd' && target === undefined))
    return undefined;
  const known = expand(target ?? '~', state);
  return known === undefined || /^[-+]/.test(known)
    ? undefined
    : within(dir, known);
}

function heldDownload(
  name: string,
  rest: readonly string[],
  dir: string | undefined,
  state: State,
): string | undefined {
  const run = runOf(name, rest);
  if (run === undefined || run.offline) return undefined;
  for (const written of run.packages) {
    const wanted = expand(written, state);
    // `{}` is what xargs or find puts in.
    if (wanted === undefined || LOCAL.test(wanted) || wanted.includes('{'))
      continue;
    if (run.exact.test(wanted)) continue;
    const place = { ...state, dir: run.dir(dir, state) };
    if (run.present(wanted, place)) continue;
    return run.answer(wanted, run.program ?? wanted, place);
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
  return runsStdin([name, ...rest]) ? stage.heredocs[0]?.body : undefined;
}

/** A download piped into a shell (`curl … | sh`) or given to one as text (`sh -c "$(curl …)"`, `bash <(curl …)`). */
function pipedIntoShell(
  pipelines: ShellPipelines,
  index: number,
  state: State,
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
  for (let at = index - 1; at >= 0 && inside(at); at -= 1) {
    inTime(state);
    if (fetches(pipelines[at])) return UNREAD_SCRIPT;
  }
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
  return commandOf(stage, stateOf({}, undefined));
}

function stateOf(env: Env, cwd: string | undefined): State {
  return {
    env,
    variables: new Map(),
    dirs: new Map([[0, cwd]]),
    done: { installs: false },
    depth: 0,
    deadline: performance.now() + MAX_MS,
  };
}

/** The words of a command behind assignments, keywords and wrappers; assignments are kept in mind. */
function commandOf(stage: Stage, state: State): string[] {
  return wordsOf(stage.words.map(unquote), state);
}

function wordsOf(words: readonly string[], state: State): string[] {
  let index = 0;
  for (; index < words.length; index += 1) {
    const word = words[index] ?? '';
    const [, assigned, value = ''] = ASSIGNMENT.exec(word) ?? [];
    const wrapper = basename(word);
    const values = WRAPPERS.get(wrapper);
    if (assigned !== undefined) {
      state.variables.set(assigned, expand(value, state));
    } else if (values !== undefined) {
      while (words[index + 1]?.startsWith('-') === true) {
        index += 1;
        const option = words[index] ?? '';
        // `command -v x` only looks x up; `env -C dir` moves to another directory.
        if (wrapper === 'command' && /^-\w*[vV]/.test(option)) return [];
        if (wrapper === 'env' && /^(?:-C|--chdir)/.test(option)) return [];
        if (values.test(option)) index += 1;
      }
      if (wrapper === 'timeout') index += 1;
    } else if (!KEYWORD.test(word) && word !== 'export') break;
  }
  const [path = '', ...rest] = words.slice(index);
  const name = basename(path);
  // `bash heavy.sh bunx tsc`: a script that is given a package manager's command.
  const script = SHELL.test(name)
    ? operandAt(rest)
    : SCRIPT.test(name)
      ? 0
      : -1;
  const given = rest.slice(SHELL.test(name) ? script + 1 : 0);
  if (script !== -1 && given.length > 1) {
    const inner = wordsOf(given, state);
    if (inner.length > 1 && MANAGER.test(inner[0] ?? '')) return inner;
  }
  return [name, ...rest];
}

/** Whether a shell or an interpreter runs what it reads from the pipe. */
function runsStdin([name = '', ...rest]: readonly string[]): boolean {
  if (INTERPRETER.test(name)) return rest.length === 0 || rest[0] === '-';
  if (!SHELL.test(name)) return false;
  const operand = operandAt(rest);
  const options = operand === -1 ? rest : rest.slice(0, operand);
  if (options.some((word) => /^-\w*[cn]\w*$/.test(word))) return false;
  if (options.some((word) => /^-\w*s$/.test(word))) return true;
  return operand === -1 || rest[operand] === '/dev/stdin';
}

/** What a command would fetch and run, when it is a package runner. */
function runOf(name: string, rest: readonly string[]): Run | undefined {
  if (name === 'bunx' || name === 'npx' || name === 'pnpx' || name === 'uvx')
    return packageRun(name, name, [], rest);
  if (!/^(?:bun|npm|pnpm|yarn|pipx|deno|go|uv)$/.test(name)) return undefined;
  let at = 0;
  while (rest[at]?.startsWith('-') === true)
    at += VALUES.before.test(rest[at] ?? '') ? 2 : 1;
  let command = `${name} ${rest[at] ?? ''}`;
  const before = rest.slice(0, at);
  if (command === 'uv tool' && rest[at + 1] === 'run') {
    at += 1;
    command = 'uv tool run';
  }
  const runner = SUBCOMMANDS[command];
  return runner === undefined
    ? undefined
    : packageRun(runner, command, before, rest.slice(at + 1));
}

function packageRun(
  runner: Runner,
  command: string,
  before: readonly string[],
  rest: readonly string[],
): Run {
  const python = /^(?:uvx?|pipx)$/.test(runner);
  const creates = /^\w+ (?:create|init|innit)$/.test(command);
  const values = python
    ? VALUES.python
    : runner === 'npx'
      ? VALUES.npm
      : VALUES.none;
  let named = python ? /^--(?:from|spec)$/ : /^(?:-p|--package)$/;
  if (runner === 'uv') named = /^--with$/;
  const packages: string[] = [];
  let program: string | undefined;
  let offline = false;
  let index = 0;
  for (; index < rest.length; index += 1) {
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
  const isNamed = packages.length > 0;
  if (!isNamed && program !== undefined && fetched(runner, program, creates))
    packages.push(program);
  const options = [...before, ...rest.slice(0, index)];
  return {
    packages:
      runner === 'uv' ? packages.flatMap((one) => one.split(',')) : packages,
    program,
    offline,
    exact: python ? EXACT_PYTHON : runner === 'go' ? EXACT_GO : EXACT,
    dir: (dir, state) => movedBy(options, dir, state),
    present: (wanted, place) => {
      const name = creates ? createdBy(wanted) : wanted;
      return isPresent(runner, name, isNamed ? program : undefined, place);
    },
    answer: (wanted, tool, place) =>
      creates
        ? exactOnly(command, wanted)
        : answerFor(runner, command, wanted, tool, place),
  };
}

/**
 * Whether a program's name can stand for a download: `deno` and `go` also run
 * local files, `uv run` runs what the project has, and `bun create a/b`
 * copies a template from GitHub.
 */
function fetched(runner: Runner, program: string, creates: boolean): boolean {
  if (creates) return /^(?:@[^/]+(?:\/[^/]+)?|[^/]+)$/.test(program);
  if (runner === 'deno') return /^(?:npm|jsr):/.test(program);
  return runner !== 'uv' && (runner !== 'go' || program.includes('@'));
}

/** The directory a runner's option moves to (`bun --cwd web x …`); a workspace's is not known. */
function movedBy(
  options: readonly string[],
  dir: string | undefined,
  state: State,
): string | undefined {
  if (options.some((word) => /^(?:-w|-ws|--workspaces?)(?:=|$)/.test(word)))
    return undefined;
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

/**
 * Whether the runner finds the tool on this machine and downloads nothing;
 * `program` is the one to run from a package named by an option (`-p`).
 */
function isPresent(
  runner: Runner,
  wanted: string,
  program: string | undefined,
  place: Place,
): boolean {
  if (runner === 'uvx')
    return !/[@=]/.test(wanted) && existsSync(join(uvTools(place.env), wanted));
  if (runner !== 'bunx' && runner !== 'npx') return false;
  const [, name = '', range] = /^(@?[^@]+)(?:@(.*))?$/.exec(wanted) ?? [];
  // A tag is asked for at the registry, and by bunx a range too.
  if (range !== undefined && (runner === 'bunx' || !/\d/.test(range)))
    return false;
  // The directory is not known, or something before this command may fill it.
  if (place.dir === undefined || (place.done.installs && range === undefined))
    return true;
  if (hasPackage(runner, name, range, place, place.dir)) return true;
  // npx looks for a program only by the name of the package it is given.
  if (range !== undefined || (runner === 'npx' && program !== undefined))
    return false;
  const bins = [name, program ?? name].map((tool) => basename(tool));
  for (const dir of upwards(place.dir, place))
    if (bins.some((bin) => existsSync(join(dir, 'node_modules', '.bin', bin))))
      return true;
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

/** Whether node_modules has the package where the runner looks for it by name. */
function hasPackage(
  runner: 'bunx' | 'npx',
  name: string,
  range: string | undefined,
  place: State,
  from: string,
): boolean {
  let isProject = false;
  for (const dir of upwards(from, place)) {
    const manifest = join(dir, 'package.json');
    const modules = join(dir, 'node_modules');
    // npx: the nearest project, or the workspaces around it.
    if (
      runner === 'bunx' ||
      !isProject ||
      (existsSync(manifest) &&
        readFileSync(manifest, 'utf8').includes('"workspaces"'))
    ) {
      const found = join(modules, name, 'package.json');
      if (range === undefined ? existsSync(found) : satisfies(found, range))
        return true;
    }
    if (runner === 'bunx') return false;
    isProject ||= existsSync(manifest) || existsSync(modules);
  }
  return false;
}

/** A directory and those around it, as long as there is time. */
function* upwards(from: string, state: State): Generator<string> {
  for (let dir = from; ; dir = dirname(dir)) {
    inTime(state);
    yield dir;
    if (dirname(dir) === dir) return;
  }
}

/** Ends the reading of a line that takes too long. */
function inTime({ deadline }: State): void {
  if (performance.now() > deadline) throw new Error('out of time');
}

function satisfies(manifest: string, range: string): boolean {
  if (!existsSync(manifest)) return false;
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
  place: Place,
): string {
  const name = wanted.replace(/(?<=.)(?:@|==|[<>~!]=?).*$/s, '');
  const option = runner === 'uv' ? '--with ' : '';
  const start = `\`${command} ${option}${wanted}\` would download a package without an exact version and run it.`;
  const bin = tool === wanted ? name : tool;
  if (/^(?:bunx|npx|pnpx|yarn)$/.test(runner) && hasScript(bin, place))
    return `${start} Run the project's own script: \`bun run ${bin}\`.`;
  const exact = `name the exact version: \`${command} ${name}@<x.y.z>\``;
  const own = `${start} Run the project's own copy`;
  const installed = `${own}: \`${command} --no-install ${bin}\` (first \`bun install --frozen-lockfile\`, or the project's own install command, where node_modules is missing). If the project does not have it, add it as a pinned dependency or ${exact}.`;
  const answers = {
    bunx: installed,
    npx: installed,
    pnpx: `${own}: \`pnpm exec ${bin}\`, or ${exact}.`,
    yarn: `${own}: \`yarn exec ${bin}\`, or ${exact}.`,
    uvx: `${start} Instead, ${exact}.`,
    uv: `${start} Add it as a dependency of the project, or name the exact version: \`${command} --with ${name}==<x.y.z>\`.`,
    deno: `${start} Instead, ${exact}.`,
    pipx: `${start} Instead, name the exact version: \`pipx run --spec ${name}==<x.y.z> ${bin}\`.`,
    go: `${start} Instead, name the exact version: \`go run ${name}@v<x.y.z>\`, or leave it out to take the one in go.mod.`,
  } satisfies Record<Runner, string>;
  return answers[runner];
}

/** Whether the nearest package.json has a script of that name that is not such a download itself. */
function hasScript(name: string, place: Place): boolean {
  if (place.dir === undefined) return false;
  for (const dir of upwards(place.dir, place)) {
    const manifest = join(dir, 'package.json');
    if (!existsSync(manifest)) continue;
    try {
      const found: unknown = JSON.parse(readFileSync(manifest, 'utf8'));
      const scripts = isRecord(found) ? found.scripts : undefined;
      if (!isRecord(scripts) || !Object.hasOwn(scripts, name)) return false;
      return !/\b(?:bunx|bun x|npx|pnpx|dlx)\b/.test(String(scripts[name]));
    } catch {
      return false;
    }
  }
  return false;
}

/** The answer for `npm create` and its like, which have no option against the download. */
function exactOnly(command: string, wanted: string): string {
  const name = wanted.replace(/(?<=.)@.*$/s, '');
  return `\`${command} ${wanted}\` would download the package \`${createdBy(name)}\` without an exact version and run it. Instead, name the exact version: \`${command} ${name}@<x.y.z>\`.`;
}

/** The package behind `npm create <name>`: `create-<name>`, `@scope/create` or `@scope/create-<name>`. */
function createdBy(wanted: string): string {
  const [, scope, name = '', version = ''] =
    /^(?:(@[^/@]+)(?:\/|(?=@|$)))?([^@]*)(@.*)?$/.exec(wanted) ?? [];
  const made = name === '' ? 'create' : `create-${name}`;
  return `${scope === undefined ? '' : `${scope}/`}${made}${version}`;
}

/** An install, a script or a target that may be one, or a copy or link of node_modules, before a runner in the same line. */
function bringsModules(name: string, rest: readonly string[]): boolean {
  if (SCRIPT.test(name) || SETUP.test(name)) return true;
  if (SHELL.test(name)) return operandAt(rest) !== -1;
  if (/^(?:cp|ln|rsync|mv)$/.test(name))
    return rest.some((word) => word.includes('node_modules'));
  if (name === 'yarn' && rest.length === 0) return true;
  const isManager = /^(?:bun|npm|pnpm|yarn)$/.test(name);
  return (
    (isManager || /^(?:bunx|npx|pnpx|make|just|node)$/.test(name)) &&
    rest.some(
      (word) =>
        (isManager && INSTALL.test(word)) ||
        (!word.startsWith('-') && SETUP.test(word)),
    )
  );
}

/** The place of a shell's script among its words, after its options (`-o` takes a value); -1 without one. */
function operandAt(rest: readonly string[]): number {
  if (rest.some((word) => /^-\w*c$/.test(word))) return -1;
  return rest.findIndex(
    (word, index) =>
      !/^[-+<]/.test(word) && !/^[-+]\w*[oO]$/.test(rest[index - 1] ?? ''),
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
  'bun create': 'bunx',
  'npm create': 'npx',
  'npm init': 'npx',
  'npm innit': 'npx',
  'pnpm create': 'pnpx',
  'yarn create': 'yarn',
  'uv tool run': 'uvx',
  'uv run': 'uv',
  'pipx run': 'pipx',
  'deno run': 'deno',
  'go run': 'go',
};

type Runner =
  | 'bunx'
  | 'npx'
  | 'pnpx'
  | 'yarn'
  | 'uvx'
  | 'uv'
  | 'pipx'
  | 'deno'
  | 'go';

type ShellPipelines = readonly (readonly Stage[])[];

/** One call of a package runner. */
interface Run {
  /** The packages it names, as written. */
  readonly packages: readonly string[];
  readonly program: string | undefined;
  readonly offline: boolean;
  readonly exact: RegExp;
  readonly dir: (dir: string | undefined, state: State) => string | undefined;
  readonly present: (wanted: string, place: Place) => boolean;
  readonly answer: (wanted: string, tool: string, place: Place) => string;
}

interface Place extends State {
  readonly dir: string | undefined;
}

/** What the line has done up to a command. */
interface State {
  readonly env: Env;
  /** The variables the line sets; undefined for a value the guard cannot know. */
  readonly variables: Map<string, string | undefined>;
  /** The working directory by subshell, 0 for the line itself; undefined when not known. */
  readonly dirs: Map<number, string | undefined>;
  /** Shared with the lines inside this one. */
  readonly done: { installs: boolean };
  readonly depth: number;
  /** When to give up, on the clock of `performance.now()`. */
  readonly deadline: number;
}

type Env = Readonly<Record<string, string | undefined>>;

interface Deny {
  readonly hookSpecificOutput: {
    readonly hookEventName: 'PreToolUse';
    readonly permissionDecision: 'deny';
    readonly permissionDecisionReason: string;
  };
}
