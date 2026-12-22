/**
 * The secret guard (issue #5) as a plugin `PreToolUse` hook on `Bash`,
 * `Read` and `Grep`: a command that would print a secret value into the
 * session (`cat .env`, `base64 .env`, `printenv`, `env -0`,
 * `bun -e ... .env`, `kubectl get secret -o yaml`, `bao kv get`, a
 * password-manager read), or a `Read` or `Grep` of a secret file, is not run
 * silently. The hook answers `ask` with the reason and the broker way, so
 * only a person in the permission prompt can allow that one command; a
 * headless run (`claude -p`, an eval, an agent without a person) has nobody
 * to answer and the call is refused.
 *
 * Lightweight defense-in-depth guardrail only — NOT a hard OS or sandbox
 * isolation boundary. A determined command or script can still obfuscate
 * reads or invoke arbitrary code; least privilege, short-lived credentials
 * and OS/container isolation are the real protection.
 *
 * The line is read in two views, and either one is enough to ask:
 *  - `shell-lines.ts` reads it as a shell does: quotes, comments, heredocs,
 *    substitutions and redirections. Quoted text stays whole, so an inline
 *    script (`bun -e "…"`, `python3 - <<EOF`) is matched as one text. The
 *    line given to `sh -c`, `eval` or ssh and a heredoc fed to a shell are
 *    read again as lines of their own.
 *  - the second view splits at every separator and ignores quotes, so a
 *    quoting mistake of the first cannot hide a command. It is left out
 *    only where all shells read the quotes alike and every program just
 *    reads or prints text (`INERT`): there, `rg "a|env|b"` is no dump.
 *
 * Leading `VAR=value`, `sudo`, `command`, shell keywords and a
 * command-wrapping `env` are removed, output redirections too (a write
 * prints nothing), and a path before the program. Quoted message arguments
 * (`-m`, `--body`, `--title`, git's and gh's `-t` and `-b`, unless they run
 * a command) are text. The defaults run on the whole line before the repo's
 * own patterns. A dump piped straight into a count-only filter (`wc`,
 * `grep -c`, `grep -q`) prints no value and passes.
 *
 * A repo extends the list in its `harness.config.ts` under
 * `secretGuard: { commands: ['<regex>', …] }`, matched case-insensitively
 * against each simple command. The file is parsed, never imported: it may
 * be foreign code. Pure apart from stdin, stdout and that one read; it calls
 * no model. It fails closed: a hook that crashes or times out lets the
 * command run, so an error, a line it cannot read to its end, commands of
 * more than `MAX_COMMAND` characters (heredoc text does not count) and an
 * unreadable event are answered with `ask`. The regex engine reports a
 * match it gave up on as no match, so a match over `MAX_MATCH_MS` asks too;
 * a repo's patterns run on a thread that `MAX_MS` bounds, since a match may
 * also never end. A line that takes longer than `MAX_MS` to read asks too.
 *
 * Cost: one Bun start (about 8 ms) per `Bash`, `Read` or `Grep` call, no
 * tokens unless it asks. The run guard (`run-guard.ts`) shares that start.
 */
import { join } from 'node:path';
import { jqReads } from './jq-reads.ts';
import { heldRun } from './run-guard.ts';
import { readShell, unquote } from './shell-lines.ts';
import type { Stage } from './shell-lines.ts';

/** More command text than this in one line is not checked but asked about. */
const MAX_COMMAND = 16 * 1024;
/** The same for the whole text, heredoc bodies included. */
const MAX_TEXT = 1024 * 1024;
/** Well below the hook entry's timeout, which would let the command run. */
const MAX_MS = 1500;
/**
 * The engine gives a match up after about 250 ms and more, measured with Bun
 * 1.4.5; the default patterns need under 10 ms on the longest command.
 */
const MAX_MATCH_MS = 100;
/** The longest dump the answer quotes. */
const MAX_SHOWN = 200;

/** Characters of a file name, glob characters included (`.env*`, `.env.?`). */
const NAME = String.raw`[\w.*?\[\]-]`;
const SECRET_FILE = String.raw`(?<![^\s/'"=<])(?:\.env(?!\.(?:example|sample|template|dist)(?!${NAME}))${NAME}*|\.netrc|\.npmrc|\.pgpass|\.kube/config|id_(?:rsa|ecdsa|ed25519)|${NAME}+\.(?:pem|key)|\.aws/credentials|credentials\.json)(?=$|[\s'"|;&)]|\$[\w({])`;
const SECRET_NAME = String.raw`(?:\w*_)?(?:TOKEN|SECRET|PASSWORD|PASSWD|PASS|KEY|APIKEY|CREDENTIALS?|AUTH|PRIVATE|DSN|DATABASE_URL)(?:_\w*)?\b`;
/** The options before an inline script; a lookahead, so they are matched once and never again for each position of the script. */
const INLINE_SCRIPT = String.raw`\s+(?=(?:-\S+\s+)*(?:-\w*[ecpr]|--eval|--print|eval)\b)[\s\S]*`;
const INLINE_ENV = String.raw`(?:\bprocess(?:['"]\))?(?:\s*(?:\?\.|\.)\s*|\s*(?:\?\.)?\[\s*['"\x60])env\b|\b(?:Bun|Deno)\.env\b|\benviron\b|\$_ENV|\$_SERVER|\bgetenv\b)`;
/** The value of an assignment. Its parts exclude each other, so a failed match cannot try 2^n splits. */
const VALUE = String.raw`(?:\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|[^\s'"\\])*`;
const ENV_OPT = String.raw`(?:-0|--null|-i|--ignore-environment|-u\s+\S+|--unset(?:=|\s+)\S+|\w+=${VALUE})`;

/** The default patterns: each a regular expression on one simple command. */
const DEFAULT_COMMANDS: readonly string[] = [
  String.raw`^(?:cat|less|more|head|tail|bat|nl|grep|egrep|rg|awk|strings|xxd|od|base64|hexdump|tac|rev|cut|tr|source|\.)(?:\s|<).*${SECRET_FILE}`,
  String.raw`^sed\s(?!(?:.*\s)?(?:-[a-z]*i|--in-place))(?=.*${SECRET_FILE})`,
  String.raw`^(?:env|printenv)(?:\s+${ENV_OPT})*$`,
  String.raw`^(?:set|export(?:\s+-p)?|declare\s+-[a-z]*[px][a-z]*)$`,
  String.raw`^printenv\s+(?:.*\s)?${SECRET_NAME}`,
  String.raw`^(?:echo|printf)\b[\s\S]*\$\{?${SECRET_NAME}`,
  String.raw`^(?:bun|node|deno|python\d*(?:\.\d+)?|ruby|perl|php)${INLINE_SCRIPT}(?:${SECRET_FILE}|${INLINE_ENV})`,
  String.raw`^(?:bao|vault)\s+(?:kv\s+get|read)\b`,
  String.raw`^(?:kubectl|oc)\s(?=.*\bget\b)(?=.*\bsecrets?\b)(?=.*(?:\s-o\s*=?\s*|--output[=\s]+)(?:yaml|json|jsonpath|go-template|template|custom-columns))`,
  String.raw`^op\s+read\b`,
  String.raw`^op\s+item\s+get\b.*--reveal`,
  String.raw`^security\s+find-(?:generic|internet)-password\b.*\s-[a-z]*[wg][a-z]*\b`,
  String.raw`^(?:kubectl|oc)\s+config\s+view\b.*--raw`,
  String.raw`^gh\s+auth\s+token\b`,
  String.raw`^(?:pass|gopass)\s+show\b`,
  String.raw`^bw\s+get\s+(?:password|item|notes)\b`,
  String.raw`^lpass\s+show\b`,
  String.raw`^aws\s+secretsmanager\s+get-secret-value\b`,
  String.raw`^aws\s+ssm\s+get-parameters?\b.*--with-decryption`,
  String.raw`^gcloud\s+secrets\s+versions\s+access\b`,
  String.raw`^az\s+keyvault\s+secret\s+show\b`,
  String.raw`^doppler\s+secrets(?:\s+(?:get|download)\b|$|\s+-)`,
  String.raw`^infisical\s+(?:secrets\s+get|export)\b`,
  String.raw`^sops\s+(?:-d|--decrypt)\b`,
];

/** Case-sensitive defaults: `ENV` is the environment in Ruby and Perl, `env` is any name. */
const CASE_SENSITIVE_COMMANDS: readonly RegExp[] = [
  new RegExp(
    String.raw`^(?:ruby|perl)${INLINE_SCRIPT.replace('ecpr', 'ecprE')}\bENV\b`,
  ),
];

const BROKER_WAY =
  "Work with the secret by reference instead: create, rotate, grant and revoke it through the secret broker, read only its metadata (version, age, consumers), and debug through telemetry or the broker's redacting `run`. Never ask a person to paste a value into the chat; point them to the console form or a local setup script that writes it straight into the secrets store.";
/** Not behind a keyword: in `{ grep -q x; cat; }` the rest still prints. */
const COUNT_ONLY = /^(?:wc\b|grep\s+(?:-\w*[cq]\w*|--count|--quiet)\b)/;
const KEYWORD = String.raw`(?:if|then|elif|else|while|until|do|!|\{)`;
const PREFIX = new RegExp(
  String.raw`^(?:\w+=${VALUE}\s+|(?:sudo|command|exec|nohup|time|${KEYWORD})\s+|env\s+(?:${ENV_OPT}\s+)*(?![-\s]|\w+=|$))+`,
);
const GROUPED = new RegExp(String.raw`^\s*${KEYWORD}\s`);
const SHELL = /^(?:ba|z|da|k)?sh$/;
const INTERPRETER = /^(?:python\d*(?:\.\d+)?|node|bun|deno|ruby|perl|php)$/;
/** Programs that only read or print their arguments and run none of them. */
const INERT =
  /^(?:cd|ls|echo|printf|grep|egrep|rg|jq|cat|head|tail|wc|sort|uniq)$/;
/** Quoting that shells read differently, or that `readShell` reads only roughly. */
const AMBIGUOUS = /[`#]|\$['"{]|<<|\bcase\b/;
/** One quoted string and nothing else, with no expansion in it. */
const PLAIN_QUOTED = /^(?:'[^']*'|"(?:\\[\s\S]|[^"\\$`])*")$/;
const MESSAGE_FLAG = /^(?:-m|--message|--body|--title|--notes)$/;
/** `-t` and `-b` are the title and body only for git and gh. */
const SHORT_FLAG = /^-[tb]$/;

/** The patterns of the view that ignores quotes; `readShell` serves the other one. */
const LOOSE_INNER =
  /^(?:(?:ba|z|da)?sh\s+(?:-[a-z]+\s+)*-[a-z]*c\s+|ssh\s.*?)(['"])([\s\S]*)\1\s*$/;
const LOOSE_HEREDOC = /(?<!<)<<-?[ \t]*(['"]?)(\w+)\1/;
/** A quoted message argument; a double-quoted one that runs a command stays. */
const QUOTED = String.raw`(?:'[^']*'|"(?:\\.|[^"\\$\x60]|\$(?!\())*")`;
const LOOSE_MESSAGE = new RegExp(
  String.raw`(\s(?:(?:-m|--message|--body|--title|--notes)(?:\s+|=)|-[tb](?:\s+|=)(?<=\b(?:git|gh)\s[^;&|\n]*)))${QUOTED}`,
  'g',
);
/** An output redirection and its target (including fd duplications like `2>&1`): a write prints nothing. */
const REDIRECT = /(?:\d|&)?>>?\s*(?:&(?:\d+|-)|'[^']*'|"[^"]*"|[^\s;&|<>]+)/g;
/** A redirection of stdout: `>`, `1>`, `&>`, `1<&2`, and not `2>` or `2>>`. */
const MOVES_STDOUT = /(?:^|[^\d>])(?:0*1)?>|(?:^|\D)0*1<[>&]/;
const FILE_TOOLS: Readonly<Record<string, readonly string[]>> = {
  Read: ['file_path'],
  Grep: ['path', 'glob'],
};

if (import.meta.main) {
  const answer = await answerTo(await Bun.stdin.text()).catch(unread);
  if (answer !== undefined) console.log(JSON.stringify(answer));
  // A worker that is still busy would keep the process alive.
  process.exit(0);
}

async function answerTo(
  text: string,
): Promise<Ask | ReturnType<typeof heldRun>> {
  const event = parsed(text);
  // The question about a secret comes first and waits for nothing: past the hook's timeout the command would run.
  return (await secretAnswer(event)) ?? heldRun(event);
}

async function secretAnswer(event: unknown): Promise<Ask | undefined> {
  const root =
    process.env.CLAUDE_PROJECT_DIR ??
    (isRecord(event) && typeof event.cwd === 'string' ? event.cwd : '');
  const answer = decide(event);
  if (answer !== undefined || root === '') return answer;
  const extra = await repoCommands(root);
  return extra.length === 0 ? undefined : decideInTime(event, extra);
}

/** `decide` on a thread of its own: an `ask` when it takes too long. */
async function decideInTime(
  event: unknown,
  extra: readonly string[],
): Promise<Ask | undefined> {
  const worker = new Worker(new URL('secret-guard-worker.ts', import.meta.url));
  const answer = new Promise<Ask | undefined>((resolve, reject) => {
    worker.addEventListener(
      'message',
      (message: MessageEvent<Ask | undefined>) => {
        resolve(message.data);
      },
    );
    worker.addEventListener('error', () => {
      reject(new Error("the repo's patterns failed"));
    });
  });
  const late = Bun.sleep(MAX_MS).then(() => {
    throw new Error(`the repo's patterns took longer than ${MAX_MS} ms`);
  });
  worker.postMessage({ event, extra }, []);
  return Promise.race([answer, late]);
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('the event is not JSON');
  }
}

/** The hook's answer to one tool call, `undefined` to let it run. */
export function decide(
  input: unknown,
  extra: readonly string[] = [],
): Ask | undefined {
  try {
    if (!isRecord(input) || typeof input.hook_event_name !== 'string')
      throw new Error('it is no hook event');
    if (input.hook_event_name !== 'PreToolUse') return undefined;
    const tool = input.tool_name;
    if (tool !== 'Bash' && tool !== 'Read' && tool !== 'Grep') return undefined;
    if (!isRecord(input.tool_input)) throw new Error('it has no tool input');
    const dump =
      tool === 'Bash'
        ? commandDump(input.tool_input.command, extra)
        : secretFileUse(tool, input.tool_input);
    return dump === undefined ? undefined : held(dump);
  } catch (error) {
    return unread(error);
  }
}

function commandDump(
  command: unknown,
  extra: readonly string[],
): string | undefined {
  if (typeof command !== 'string') throw new Error('it has no command');
  const dump = findDump(command);
  if (dump !== undefined || extra.length === 0) return dump;
  return findDump(command, compile(extra));
}

function held(dump: string): Ask {
  const shown = dump.length > MAX_SHOWN ? `${dump.slice(0, MAX_SHOWN)}…` : dump;
  return ask(
    `Secret guard (defense-in-depth guardrail, not an OS isolation boundary): \`${shown}\` may print a secret value into the session. Only a person may allow it, once. ${BROKER_WAY}`,
    `The secret guard held \`${shown}\`. ${BROKER_WAY}`,
  );
}

/** The answer to a call the guard cannot check: a silent hook would let it run. */
function unread(error: unknown): Ask {
  const why = error instanceof Error ? error.message : String(error);
  return ask(
    `Secret guard: could not read this call (${why}), so it may print a secret value. Only a person may allow it, once.`,
    `The secret guard could not read this call (${why}). Split a long or nested command into simple ones.`,
  );
}

function ask(reason: string, context: string): Ask {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: reason,
      additionalContext: context,
    },
  };
}

/**
 * The first simple command of `line` that matches a pattern, `undefined`
 * when none does. Throws when it finds none in a line that is too long or
 * that it cannot read to its end.
 */
export function findDump(
  line: string,
  compiled: readonly RegExp[] = patterns(),
): string | undefined {
  if (line.length > MAX_TEXT)
    throw new Error(`it is longer than ${MAX_TEXT} characters`);
  const seen = new Set<string>();
  const queue: Line[] = [{ text: line }];
  let complete = true;
  let budget = 4 * MAX_COMMAND;
  const deadline = performance.now() + MAX_MS;
  const matches = (text: string): boolean =>
    text !== '' &&
    compiled.some((pattern) => {
      const start = performance.now();
      if (pattern.test(text)) return true;
      if (performance.now() - start > MAX_MATCH_MS)
        throw new Error('a pattern took too long to match');
      return false;
    });
  for (const item of queue) {
    if (performance.now() > deadline)
      throw new Error(`it takes longer than ${MAX_MS} ms to read`);
    const heredoc = item.heredoc === true;
    const key = `${heredoc ? 'heredoc' : 'line'} ${item.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const read = readShell(item.text, { limit: MAX_COMMAND, heredoc });
    const stages = read.pipelines.map((pipeline) => pipeline.map(strictStage));
    const loose =
      heredoc || (read.complete && isInert(item.text, stages))
        ? []
        : loosePipelines(item.text);
    for (const pipeline of [...stages, ...loose]) {
      const found = dumpOf(pipeline, matches);
      if (found !== undefined) return found;
      queue.push(...pipeline.flatMap((stage) => stage.lines));
    }
    if (!read.complete && item.loose !== true) complete = false;
    budget -= heredoc ? 0 : Math.min(item.text.length, MAX_COMMAND);
    if (budget < 0) throw new Error('it nests too many command lines');
  }
  if (!complete)
    throw new Error('it ends inside a quote, a substitution or a heredoc');
  return undefined;
}

/** The first command of a pipeline that matches, unless its output is only counted. */
function dumpOf(
  pipeline: readonly Command[],
  matches: (text: string) => boolean,
): string | undefined {
  return pipeline.find(
    ({ text, scripts, reads, redirected }, index) =>
      (reads || [text, ...scripts].some(matches)) &&
      (redirected || pipeline[index + 1]?.counts !== true),
  )?.text;
}

function isInert(
  text: string,
  pipelines: readonly (readonly Command[])[],
): boolean {
  return (
    !AMBIGUOUS.test(text) &&
    pipelines.flat().every((stage) => INERT.test(program(stage.text)))
  );
}

/** A command as `readShell` gives it, with the scripts and command lines it runs. */
function strictStage(stage: Stage): Command {
  const name = program(simple(stage.words.join(' ')));
  const text = simple(withoutMessages(stage.words, name).join(' '));
  const lines = innerLines(stage.words, name);
  const scripts: string[] = [];
  const operands = stage.words.slice(1);
  const readsScript =
    INTERPRETER.test(name) &&
    (operands.at(-1) === '-' || operands.every((word) => word.startsWith('-')));
  for (const { body, expands } of stage.heredocs) {
    if (SHELL.test(name) || name === 'ssh') {
      lines.push({ text: body });
      continue;
    }
    if (expands) lines.push({ text: body, heredoc: true });
    if (!readsScript) continue;
    if (body.length > MAX_COMMAND)
      throw new Error(`its script is longer than ${MAX_COMMAND} characters`);
    scripts.push(`${name} -e ${body}`);
  }
  return {
    text,
    reads: name === 'jq' && jqReadsSecret(stage.words),
    counts: counts(stage.words.join(' ')),
    redirected: stage.redirected,
    scripts,
    lines,
  };
}

/** Whether a `jq` call, whatever stands before the program, reads a secret. */
function jqReadsSecret(words: readonly string[]): boolean {
  const start = words.findIndex((word) => basename(word) === 'jq');
  const { environment, files } = jqReads(words.slice(start + 1).map(unquote));
  const secret = new RegExp(`^(?:.*/)?${SECRET_FILE}`, 's');
  return environment || files.some((file) => secret.test(file));
}

/** A message argument that is one plain quoted string is text, unless the program prints it. */
function withoutMessages(words: readonly string[], name: string): string[] {
  if (INERT.test(name)) return [...words];
  const short = name === 'git' || name === 'gh';
  const isFlag = (word: string): boolean =>
    MESSAGE_FLAG.test(word) || (short && SHORT_FLAG.test(word));
  return words.map((word, index) => {
    if (PLAIN_QUOTED.test(word))
      return isFlag(words[index - 1] ?? '') ? "''" : word;
    const flag = /^-[\w-]+(?==)/.exec(word)?.[0];
    return flag !== undefined &&
      isFlag(flag) &&
      PLAIN_QUOTED.test(word.slice(flag.length + 1))
      ? `${flag}=''`
      : word;
  });
}

/** The command lines that `sh -c` (also behind docker, timeout, …), `eval` and ssh get as text. */
function innerLines(words: readonly string[], name: string): Line[] {
  if (name === 'eval') return [{ text: words.slice(1).map(unquote).join(' ') }];
  if (name === 'ssh')
    return words
      .filter((word) => /^\$?['"]/.test(word))
      .map((word) => ({ text: unquote(word) }));
  const shell = words.findIndex((word) => SHELL.test(unquote(basename(word))));
  if (shell === -1) return [];
  const flag = words.findIndex(
    (word, index) => index > shell && /^-\w*c$/.test(word),
  );
  const line = flag === -1 ? undefined : words[flag + 1];
  return line === undefined ? [] : [{ text: unquote(line) }];
}

/**
 * The commands of a line split at every separator, quoted or not. Coarse,
 * but a wrong idea of where a quote ends cannot hide a command from it.
 */
function loosePipelines(line: string): Command[][] {
  const text = withoutHeredocs(line);
  if (text.length > MAX_COMMAND)
    throw new Error(`it is longer than ${MAX_COMMAND} characters`);
  return (
    text
      .replace(LOOSE_MESSAGE, "$1''")
      // `set(` in a script is a call, not the shell's `set`.
      .replace(/\w(?=\()/g, '$&.')
      .split(/;|&&|\|\||\n|(?<![<>])&(?!>)|\$\(|[()`]/)
      .map((pipeline) =>
        pipeline.split('|').map((part) => {
          const stage = simple(part.replace(REDIRECT, ' '));
          const inner = LOOSE_INNER.exec(stage)?.[2];
          return {
            text: stage,
            reads: false,
            counts: counts(part),
            redirected: MOVES_STDOUT.test(part),
            scripts: [],
            lines: inner === undefined ? [] : [{ text: inner, loose: true }],
          };
        }),
      )
  );
}

/** Drops each heredoc body, unless the program it feeds runs it. */
function withoutHeredocs(text: string): string {
  const kept: string[] = [];
  let end: string | undefined;
  for (const line of text.split('\n')) {
    if (end !== undefined) {
      if (line.trim() === end) end = undefined;
      continue;
    }
    const heredoc = LOOSE_HEREDOC.exec(line);
    if (heredoc === null) {
      kept.push(line);
      continue;
    }
    const before = line.slice(0, heredoc.index);
    const command = before.split(/;|&&|\|\||\||&|\$\(|[()`]/).at(-1) ?? '';
    const name = program(simple(command.replace(REDIRECT, ' ')));
    if (SHELL.test(name) || INTERPRETER.test(name) || name === 'ssh')
      kept.push(line);
    else {
      kept.push(before + line.slice(heredoc.index + heredoc[0].length));
      end = heredoc[2];
    }
  }
  return kept.join('\n');
}

/** `Read <path>` or `Grep <path>` when a file tool's path or glob names a secret file. */
function secretFileUse(
  tool: string,
  fields: Readonly<Record<string, unknown>>,
): string | undefined {
  const file = new RegExp(SECRET_FILE);
  const path = (FILE_TOOLS[tool] ?? [])
    .map((key) => fields[key])
    .find((value) => typeof value === 'string' && file.test(value));
  return typeof path === 'string' ? `${tool} ${path}` : undefined;
}

/** The default patterns plus a repo's own, compiled; an invalid one is skipped. */
export function patterns(extra: readonly string[] = []): RegExp[] {
  return [
    ...compile(DEFAULT_COMMANDS),
    ...CASE_SENSITIVE_COMMANDS,
    ...compile(extra),
  ];
}

/** Each source as a case-insensitive pattern; an invalid one is skipped. */
function compile(sources: readonly string[]): RegExp[] {
  return sources.flatMap((source) => {
    try {
      return [new RegExp(source, 'is')];
    } catch {
      console.error(`secret guard: skipped an invalid pattern: ${source}`);
      return [];
    }
  });
}

/**
 * The `secretGuard.commands` of the repo's `harness.config.ts`, read as text
 * and never run. The hook runs from the installed plugin, which has no
 * packages, so this reads one shape only: `secretGuard: { commands: [...] }`
 * holding quoted string literals (comments and a trailing comma allowed).
 * Empty when the file or the key is missing; anything else in the list ends
 * the read with a note on stderr.
 */
export async function repoCommands(root: string): Promise<string[]> {
  const file = Bun.file(join(root, 'harness.config.ts'));
  if (!(await file.exists())) return [];
  const source = await file.text();
  const start = /\bsecretGuard\s*:\s*\{\s*commands\s*:\s*\[/.exec(source);
  if (start === null) return [];
  const commands: string[] = [];
  let rest = source.slice(start.index + start[0].length);
  for (;;) {
    rest = rest.replace(/^(?:\s|,|\/\/[^\n]*)+/, '');
    if (rest.startsWith(']')) return commands;
    const literal = /^(['"])((?:\\.|(?!\1)[^\\\n])*)\1/.exec(rest);
    if (literal === null) {
      console.error(
        'secret guard: secretGuard.commands holds more than string literals; read up to there',
      );
      return commands;
    }
    commands.push(unescape(literal[2] ?? ''));
    rest = rest.slice(literal[0].length);
  }
}

/** A string literal's body with its escapes resolved (`\\` to `\`, `\n` to a newline). */
function unescape(body: string): string {
  const named: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r' };
  return body.replace(/\\(.)/g, (_, char: string) => named[char] ?? char);
}

/** Whether a command only counts what it reads and prints no line of it. */
function counts(command: string): boolean {
  return !GROUPED.test(command) && COUNT_ONLY.test(simple(command));
}

/** One simple command: trimmed, prefixes removed, the program without its path. */
function simple(text: string): string {
  const command = text.trim().replace(PREFIX, '');
  const name = program(command);
  return basename(name) + command.slice(name.length);
}

function program(command: string): string {
  return /^\S*/.exec(command)?.[0] ?? '';
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One simple command, with what it runs besides itself. */
interface Command {
  readonly text: string;
  /** Reads a secret by its arguments, whatever the patterns say. */
  readonly reads: boolean;
  readonly counts: boolean;
  /** Its stdout does not reach the next command, so a counter there hides nothing. */
  readonly redirected: boolean;
  readonly scripts: readonly string[];
  readonly lines: Line[];
}

interface Line {
  readonly text: string;
  /** The body of an unquoted heredoc: only its substitutions run. */
  readonly heredoc?: boolean;
  /** Cut out without regard to quotes: it may end anywhere. */
  readonly loose?: boolean;
}

interface Ask {
  readonly hookSpecificOutput: {
    readonly hookEventName: 'PreToolUse';
    readonly permissionDecision: 'ask';
    readonly permissionDecisionReason: string;
    readonly additionalContext: string;
  };
}
