/**
 * The secret guard (issue #5) as a plugin `PreToolUse` hook on `Bash`,
 * `Read` and `Grep`: a command that would print a secret value into the
 * session (`cat .env`, `printenv`, `kubectl get secret -o yaml`, `bao kv get`,
 * a password-manager read), or a `Read` or `Grep` of a secret file, is not
 * run silently. The hook answers `ask` with the reason and the
 * broker way, so only a person in the permission prompt can allow that one
 * command; a headless run (`claude -p`, an eval, an agent without a person)
 * has nobody to answer and the call is refused. Best effort: least privilege
 * and short-lived credentials are the real protection.
 *
 * Heredoc bodies (unless a shell, ssh or an interpreter reads them) and
 * quoted message arguments (`-m`, `--body`, `--title`, git's and gh's `-t`
 * and `-b`, unless they run a command) are text and are dropped first.
 * Each simple command of the line (split at `;`, `&&`, `||`, `|`, `&`,
 * newlines, `$(`, `(`, `)` and backticks, leading `VAR=value`, `sudo`,
 * `command`, `exec`, `nohup` and `time` removed, output redirections removed
 * because a write prints nothing, a path before the program dropped,
 * `sh -c '…'` and ssh's quoted command read inside) is matched. The defaults
 * run on the whole line before the repo's own patterns, so a slow repo
 * pattern cannot time the hook out before they ran. A dump piped straight into a count-only filter (`wc`,
 * `grep -c`, `grep -q`) prints no value and passes.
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

/** The default patterns: each a regular expression on one simple command. */
const DEFAULT_COMMANDS: readonly string[] = [
  String.raw`^(?:cat|less|more|head|tail|bat|nl|grep|egrep|rg|awk|strings|xxd|od|source|\.)\s.*${SECRET_FILE}`,
  String.raw`^sed\s(?!(?:.*\s)?(?:-[a-z]*i|--in-place))(?=.*${SECRET_FILE})`,
  String.raw`^(?:env|printenv|set|export|declare\s+-[a-z]*[px][a-z]*|export\s+-p)$`,
  String.raw`^printenv\s+${SECRET_NAME}`,
  String.raw`^(?:echo|printf)\b.*\$\{?${SECRET_NAME}`,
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

const BROKER_WAY =
  "Work with the secret by reference instead: create, rotate, grant and revoke it through the secret broker, read only its metadata (version, age, consumers), and debug through telemetry or the broker's redacting `run`. Never ask a person to paste a value into the chat; point them to the console form or a local setup script that writes it straight into the secrets store.";
const COUNT_ONLY = /^(?:wc\b|grep\s+(?:-\w*[cq]\w*|--count|--quiet)\b)/;
const PREFIX =
  /^(?:\w+=(?:'[^']*'|"[^"]*"|\S*)\s+|(?:sudo|command|exec|nohup|time)\s+)+/;
/** A command line run by another program: `sh -c '…'`, or ssh's quoted remote command. */
const INNER = /^(?:(?:ba|z|da)?sh\s+-c\s+|ssh\s.*?)(['"])([\s\S]*)\1\s*$/;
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
/** An output redirection and its target: a write prints nothing. */
const REDIRECT = /(?:\d|&)?>>?\s*(?:'[^']*'|"[^"]*"|[^\s;&|<>]+)/g;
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
      permissionDecisionReason: `Secret guard: \`${dump}\` may print a secret value into the session. Only a person may allow it, once. ${BROKER_WAY}`,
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
  for (const pipeline of commands.split(/;|&&|\|\||\n|&(?!>)|\$\(|[()`]/)) {
    const parts = pipeline.split('|').map(simple);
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
  return compile([...DEFAULT_COMMANDS, ...extra]);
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

interface Ask {
  readonly hookSpecificOutput: {
    readonly hookEventName: 'PreToolUse';
    readonly permissionDecision: 'ask';
    readonly permissionDecisionReason: string;
    readonly additionalContext: string;
  };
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
