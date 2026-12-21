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
 * Heredoc bodies (unless a shell, ssh or an interpreter reads them) and
 * quoted message arguments (`-m`, `--body`, `--title`, git's and gh's `-t`
 * and `-b`, unless they run a command) are text and are dropped first.
 * Each simple command of the line (split at unquoted `;`, `&&`, `||`, `|`,
 * `&`, newlines, `(` and `)`, plus `$(…)` and backtick substitutions even
 * inside double quotes; leading `VAR=value`, `sudo`, `command`, `exec`,
 * `nohup`, `time` and command-wrapping `env` removed; output redirections
 * removed because a write prints nothing; a path before the program dropped;
 * `sh -c '…'` and ssh's quoted command read inside) is matched. The defaults
 * run on the whole line before the repo's own patterns, so a slow repo
 * pattern cannot time the hook out before they ran. A dump piped straight
 * into a count-only filter (`wc`, `grep -c`, `grep -q`) prints no value and
 * passes.
 *
 * A repo extends the list in its `harness.config.ts` under
 * `secretGuard: { commands: ['<regex>', …] }`, matched case-insensitively
 * against each simple command. The file is parsed, never imported: it may
 * be foreign code. Pure apart from stdin, stdout and that one read; it calls
 * no model. It fails open: input it cannot read lets the command run (exit
 * 0, no output), because the guard must never trap a session.
 *
 * Cost: one Bun start (about 8 ms) per `Bash`, `Read` or `Grep` call, no
 * tokens unless it asks. The hook entry's timeout bounds a slow repo pattern.
 */
import { join } from 'node:path';

/** Characters of a file name, glob characters included (`.env*`, `.env.?`). */
const NAME = String.raw`[\w.*?\[\]-]`;
const SECRET_FILE = String.raw`(?<![^\s/'"=<])(?:\.env(?!\.(?:example|sample|template|dist)(?!${NAME}))${NAME}*|\.netrc|\.npmrc|\.pgpass|\.kube/config|id_(?:rsa|ecdsa|ed25519)|${NAME}+\.(?:pem|key)|\.aws/credentials|credentials\.json)(?=$|[\s'"|;&)])`;
const SECRET_NAME = String.raw`(?:\w*_)?(?:TOKEN|SECRET|PASSWORD|PASSWD|PASS|KEY|APIKEY|CREDENTIALS?|AUTH|PRIVATE|DSN|DATABASE_URL)(?:_\w*)?\b`;
const INLINE_INTERPRETER = String.raw`^(?:bun|node|deno|python\d*(?:\.\d+)?|ruby|perl|php)\s+(?:-\S+\s+)*(?:-[a-z]*[ecpr]|--eval|--print|eval)\b[\s\S]*`;
const INLINE_ENV = String.raw`(?<!\.)\b(?:process\.env|Bun\.env|Deno\.env|os\.environ|os\.getenv|\$_ENV|\$_SERVER|getenv\s*\()`;
const ENV_OPT = String.raw`(?:-0|--null|-i|--ignore-environment|-u\s+\S+|--unset(?:=|\s+)\S+|\w+=(?:'[^']*'|"[^"]*"|\S*))`;

/** The default patterns: each a regular expression on one simple command. */
const DEFAULT_COMMANDS: readonly string[] = [
  String.raw`^(?:cat|less|more|head|tail|bat|nl|grep|egrep|rg|awk|strings|xxd|od|base64|hexdump|tac|rev|cut|tr|jq|source|\.)(?:\s|<).*${SECRET_FILE}`,
  String.raw`^sed\s(?!(?:.*\s)?(?:-[a-z]*i|--in-place))(?=.*${SECRET_FILE})`,
  String.raw`^(?:env|printenv)(?:\s+${ENV_OPT})*$`,
  String.raw`^(?:set|export(?:\s+-p)?|declare\s+-[a-z]*[px][a-z]*)$`,
  String.raw`^printenv\s+(?:.*\s)?${SECRET_NAME}`,
  String.raw`^(?:echo|printf)\b[\s\S]*\$\{?${SECRET_NAME}`,
  String.raw`${INLINE_INTERPRETER}(?:${SECRET_FILE}|${INLINE_ENV})`,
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

/** Case-sensitive defaults (e.g. Ruby/Perl uppercase `ENV`, avoiding lowercase `env.foo`). */
const CASE_SENSITIVE_COMMANDS: readonly RegExp[] = [
  new RegExp(String.raw`${INLINE_INTERPRETER}(?<!\.)\bENV(?:\[|\{|\.)`),
];

const BROKER_WAY =
  "Work with the secret by reference instead: create, rotate, grant and revoke it through the secret broker, read only its metadata (version, age, consumers), and debug through telemetry or the broker's redacting `run`. Never ask a person to paste a value into the chat; point them to the console form or a local setup script that writes it straight into the secrets store.";
const COUNT_ONLY = /^(?:wc\b|grep\s+(?:-\w*[cq]\w*|--count|--quiet)\b)/;
const PREFIX = new RegExp(
  String.raw`^(?:\w+=(?:'[^']*'|"[^"]*"|\S*)\s+|(?:sudo|command|exec|nohup|time)\s+|env\s+(?:${ENV_OPT}\s+)*(?![-\s]|\w+=|$))+`,
);
/** A command line run by another program: `sh -c '…'` (with optional flags), or ssh's quoted remote command. */
const INNER =
  /^(?:(?:ba|z|da)?sh\s+(?:-[a-z]+\s+)*-[a-z]*c\s+|ssh\s.*?)(['"])([\s\S]*)\1\s*$/;
/**
 * A heredoc body up to its end word (or the end of the line): text, not
 * commands, unless a shell, ssh or an interpreter reads it (`RUNS_BODY`).
 */
const HEREDOC =
  /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g;
const RUNS_BODY =
  /^(?:(?:ba|z|da|k)?sh|ssh|python\d*(?:\.\d+)?|node|bun|deno|ruby|perl|php)$/;
/** A quoted message argument; a double-quoted one that runs a command stays. */
const QUOTED = String.raw`(?:'[^']*'|"(?:\\.|[^"\\$\x60]|\$(?!\())*")`;
const MESSAGE = new RegExp(
  String.raw`(\s(?:-m|--message|--body|--title|--notes)(?:\s+|=))${QUOTED}`,
  'g',
);
/** `-t` and `-b` are the title and body only for git and gh. */
const SHORT_MESSAGE = new RegExp(
  String.raw`(?<=\b(?:git|gh)\s[^;&|\n]*)(\s-[tb](?:\s+|=))${QUOTED}`,
  'g',
);
/** An output redirection and its target (including fd duplications like `2>&1`): a write prints nothing. */
const REDIRECT = /(?:\d|&)?>>?\s*(?:&(?:\d+|-)|'[^']*'|"[^"]*"|[^\s;&|<>]+)/g;
const FILE_TOOLS: Readonly<Record<string, readonly string[]>> = {
  Read: ['file_path'],
  Grep: ['path', 'glob'],
};

/** The hook's answer to one tool call, `undefined` to let it run. */
export function decide(
  input: unknown,
  extra: readonly string[] = [],
): Ask | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const event = input as Record<string, unknown>;
  if (event.hook_event_name !== 'PreToolUse') return undefined;
  const toolInput = event.tool_input;
  if (typeof toolInput !== 'object' || toolInput === null) return undefined;
  const fields = toolInput as Record<string, unknown>;
  const tool = typeof event.tool_name === 'string' ? event.tool_name : '';
  const dump =
    tool === 'Bash'
      ? typeof fields.command === 'string'
        ? (findDump(fields.command) ??
          (extra.length > 0
            ? findDump(fields.command, compile(extra))
            : undefined))
        : undefined
      : secretFileUse(tool, fields);
  if (dump === undefined) return undefined;
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: `Secret guard (defense-in-depth guardrail, not an OS isolation boundary): \`${dump}\` may print a secret value into the session. Only a person may allow it, once. ${BROKER_WAY}`,
      additionalContext: `The secret guard held \`${dump}\`. ${BROKER_WAY}`,
    },
  };
}

/** The first simple command of `line` that matches a pattern, `undefined` when none does. */
export function findDump(
  line: string,
  compiled: readonly RegExp[] = patterns(),
): string | undefined {
  const commands = line
    .replace(HEREDOC, textBody)
    .replace(MESSAGE, "$1''")
    .replace(SHORT_MESSAGE, "$1''");
  for (const pipeline of splitPipelines(commands)) {
    const parts = splitStages(pipeline).map(simple);
    for (const [index, part] of parts.entries()) {
      const inner = INNER.exec(part)?.[2];
      if (inner !== undefined) {
        const found = findDump(inner, compiled);
        if (found !== undefined) return found;
        continue;
      }
      if (part === '' || !compiled.some((pattern) => pattern.test(part)))
        continue;
      if (COUNT_ONLY.test(parts[index + 1] ?? '')) continue;
      return part;
    }
  }
  return undefined;
}

/**
 * Splits a shell command line into pipelines at unquoted separators (`;`,
 * `&&`, `||`, `\n`, `&` not followed by `>`, `(`, `)`) and extracts `$(…)`
 * and backtick command substitutions (even inside double quotes) as
 * additional pipelines. Quoted text stays intact so inline interpreter
 * arguments (`bun -e "…"`, `python3 -c "…"`) keep their punctuation.
 */
function splitPipelines(text: string): string[] {
  const out: string[] = [];
  let buf = '';
  let quote: '' | "'" | '"' = '';
  const flush = (): void => {
    if (buf.trim() !== '') out.push(buf);
    buf = '';
  };
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index] ?? '';
    const prev = text[index - 1] ?? '';
    const next = text[index + 1] ?? '';
    if (quote === "'") {
      buf += ch;
      if (ch === "'") quote = '';
      continue;
    }
    if (ch === '\\' && index + 1 < text.length) {
      buf += ch + next;
      index += 1;
      continue;
    }
    if (ch === '$' && next === '(') {
      const end = matchingParen(text, index + 2);
      out.push(...splitPipelines(text.slice(index + 2, end)));
      index = end;
      continue;
    }
    if (ch === '`') {
      const end = matchingBacktick(text, index + 1);
      out.push(...splitPipelines(text.slice(index + 1, end)));
      index = end;
      continue;
    }
    if (quote === '"') {
      buf += ch;
      if (ch === '"') quote = '';
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      buf += ch;
      continue;
    }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      flush();
      index += 1;
      continue;
    }
    if (
      ch === ';' ||
      ch === '\n' ||
      ch === '(' ||
      ch === ')' ||
      (ch === '&' && prev !== '>' && prev !== '<' && next !== '>')
    ) {
      flush();
      continue;
    }
    buf += ch;
  }
  flush();
  return out;
}

function matchingParen(text: string, start: number): number {
  let depth = 1;
  let quote: '' | "'" | '"' = '';
  for (let index = start; index < text.length; index += 1) {
    const ch = text[index] ?? '';
    if (quote === "'") {
      if (ch === "'") quote = '';
      continue;
    }
    if (ch === '\\') {
      index += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = '';
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return text.length;
}

function matchingBacktick(text: string, start: number): number {
  for (let index = start; index < text.length; index += 1) {
    const ch = text[index] ?? '';
    if (ch === '\\') {
      index += 1;
      continue;
    }
    if (ch === '`') return index;
  }
  return text.length;
}

/** Splits one pipeline at unquoted `|`, keeping pipes inside quotes intact. */
function splitStages(pipeline: string): string[] {
  const stages: string[] = [];
  let buf = '';
  let quote: '' | "'" | '"' = '';
  for (let index = 0; index < pipeline.length; index += 1) {
    const ch = pipeline[index] ?? '';
    if (quote === "'") {
      buf += ch;
      if (ch === "'") quote = '';
      continue;
    }
    if (ch === '\\' && index + 1 < pipeline.length) {
      buf += ch + (pipeline[index + 1] ?? '');
      index += 1;
      continue;
    }
    if (quote === '"') {
      buf += ch;
      if (ch === '"') quote = '';
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === '|') {
      stages.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }
  stages.push(buf);
  return stages;
}

/** A heredoc without its body, unless the program it feeds runs the body. */
function textBody(
  heredoc: string,
  _quote: string,
  _word: string,
  rest: string,
  offset: number,
  line: string,
): string {
  const before = line.slice(line.lastIndexOf('\n', offset - 1) + 1, offset);
  const command = simple(
    before.split(/;|&&|\|\||\||&|\$\(|[()`]/).at(-1) ?? '',
  );
  return RUNS_BODY.test(command.split(/\s/)[0] ?? '') ? heredoc : ` ${rest}`;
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
      return [new RegExp(source, 'i')];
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

/** One simple command: trimmed, prefixes removed, the program without its path. */
function simple(text: string): string {
  const trimmed = text.replace(REDIRECT, ' ').trim().replace(PREFIX, '');
  return trimmed.replace(/^\S*\/(?=[^\s/]+(?:\s|$))/, '');
}

if (import.meta.main) {
  const event = readEvent(await Bun.stdin.text());
  const root =
    process.env.CLAUDE_PROJECT_DIR ??
    (isRecord(event) && typeof event.cwd === 'string' ? event.cwd : '');
  const extra = root === '' ? [] : await repoCommands(root).catch(() => []);
  const answer = decide(event, extra);
  if (answer !== undefined) console.log(JSON.stringify(answer));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The hook event on stdin, `undefined` when it is empty or not JSON (fail open). */
function readEvent(text: string): unknown {
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

interface Ask {
  readonly hookSpecificOutput: {
    readonly hookEventName: 'PreToolUse';
    readonly permissionDecision: 'ask';
    readonly permissionDecisionReason: string;
    readonly additionalContext: string;
  };
}
