/**
 * Reads a shell command line into its simple commands for the Bash guards:
 * quotes (`'…'`, `"…"`, `$'…'`), comments, substitutions, heredocs and
 * redirections as bash and zsh read them. One pass with an explicit stack,
 * so the cost grows with the length of the line and a deep nesting cannot
 * overflow the call stack.
 *
 * It is no full shell grammar (`case` patterns inside `$(…)` and quotes
 * inside `${…}` are read roughly), so the secret guard also runs a view
 * that ignores quotes. A line that ends inside a quote, a substitution or a
 * heredoc is reported as not `complete`.
 */

/**
 * The simple commands of `text`, by pipeline. With `heredoc` the text is the
 * body of an unquoted heredoc: only its substitutions are commands. Throws
 * when the commands are longer than `limit`; heredoc bodies do not count.
 */
export function readShell(
  text: string,
  options: { readonly limit: number; readonly heredoc?: boolean },
): ShellRead {
  const body = options.heredoc === true;
  const pipelines: Stage[][] = [];
  let frame = newFrame('', body ? '"' : '', LINE);
  let subshells = 0;
  const stack: Frame[] = [];
  let complete = true;
  let backticks = 0;
  let dollar = -1;
  let length = 0;
  let index = 0;

  const endStage = (): void => {
    endWord(frame);
    frame.redirect = false;
    frame.pipeline.push(frame.stage);
    frame.stage = newStage(frame.subshell);
  };
  const endPipeline = (): void => {
    endStage();
    if (frame.pipeline.some((stage) => stage.words.length > 0))
      pipelines.push(frame.pipeline);
    frame.pipeline = [];
  };
  const open = (close: ')' | '`'): void => {
    frame.word += '$()';
    stack.push(frame);
    subshells += 1;
    frame = newFrame(close, '', { id: subshells, around: frame.subshell });
    if (close === '`') backticks += 1;
  };
  const close = (): void => {
    if (frame.quote !== '' || frame.pending.length > 0) complete = false;
    endPipeline();
    if (frame.close === '`') backticks -= 1;
    frame = stack.pop() ?? newFrame('', '', LINE);
  };

  while (index < text.length) {
    const start = index;
    const counted = !body || stack.length > 0;
    const char = text[index] ?? '';
    const next = text[index + 1] ?? '';
    index += 1;
    if (char === '\\') {
      if (next !== '\n') frame.word += char + next;
      index += 1;
    } else if (char === '$' && next === '(') {
      index += 1;
      open(')');
      if (text[index] === '(') frame.arithmetic = 1;
    } else if (char === '`') {
      if (backticks > 0) {
        while (frame.close !== '`') {
          complete = false;
          close();
        }
        close();
      } else open('`');
    } else if (frame.quote === '"') {
      frame.word += char;
      if (char === '"' && !(body && stack.length === 0)) frame.quote = '';
    } else if (char === '"') {
      frame.word += char;
      frame.quote = '"';
    } else if (char === "'") {
      const end =
        dollar === start - 1
          ? ansiQuoteEnd(text, index)
          : text.indexOf("'", index);
      if (end === -1) complete = false;
      index = end === -1 ? text.length : end + 1;
      frame.word += text.slice(start, index);
    } else if (char === '#' && frame.word === '') {
      const end = text.indexOf('\n', index);
      index = end === -1 ? text.length : end;
    } else if (char === '\n') {
      endPipeline();
      for (const heredoc of frame.pending.splice(0)) {
        const end = heredocEnd(text, index, heredoc);
        if (end === undefined) complete = false;
        heredoc.stage.heredocs.push({
          body: text.slice(index, end?.start),
          expands: heredoc.expands,
        });
        // The body is no command; only the line's own characters count.
        length -= (end?.after ?? text.length) - index;
        index = end?.after ?? text.length;
      }
    } else if (/\s/.test(char)) endWord(frame);
    else if (char === '(') {
      endPipeline();
      frame.parens += 1;
      subshells += 1;
      enter(frame, { id: subshells, around: frame.subshell });
      if (next === '(' && frame.arithmetic === 0)
        frame.arithmetic = frame.parens;
    } else if (char === ')') {
      if (frame.parens === 0 && frame.close === ')') close();
      else {
        endPipeline();
        if (frame.parens > 0) enter(frame, frame.subshell.around ?? LINE);
        frame.parens = Math.max(0, frame.parens - 1);
        if (frame.parens < frame.arithmetic) frame.arithmetic = 0;
      }
    } else if (char === ';') endPipeline();
    else if (char === '|' || char === '&') {
      if (char === '&' && next === '>') continue;
      if (char === '|' && next !== '|') {
        endStage();
        if (next === '&') index += 1;
      } else {
        endPipeline();
        if (next === char) index += 1;
      }
    } else if (char === '>') {
      // `>`, `1>` and `&>` move stdout; a pipe behind it gets nothing.
      if (takeDescriptor(frame) !== 'other') frame.stage.redirected = true;
      endWord(frame);
      while (/[>|&]/.test(text[index] ?? '')) index += 1;
      frame.redirect = text[index] !== '(';
    } else if (char === '<') {
      // `1<&2` and `1<>file` move stdout too.
      if (takeDescriptor(frame) === 'stdout') frame.stage.redirected = true;
      endWord(frame);
      if (next === '<' && text[index + 1] === '<') {
        frame.stage.words.push('<<<');
        index += 2;
      } else if (next === '<' && frame.arithmetic === 0) {
        const heredoc = heredocStart(text, index + 1, frame.stage);
        if (heredoc === undefined) complete = false;
        else frame.pending.push(heredoc);
        index = heredoc?.after ?? index + 1;
      } else {
        frame.stage.words.push('<');
        if (next === '>' || next === '&') index += 1;
      }
    } else {
      frame.word += char;
      // `$$` is the process id, so the quote after it is a plain one.
      if (char === '$') dollar = dollar === start - 1 ? -1 : start;
    }
    if (counted) length += index - start;
    if (length > options.limit)
      throw new Error(`it is longer than ${options.limit} characters`);
  }
  if (stack.length > 0 || frame.pending.length > 0) complete = false;
  if (frame.quote !== '' && !body) complete = false;
  while (stack.length > 0) close();
  if (!body) endPipeline();
  return { pipelines, complete };
}

function newFrame(
  close: Frame['close'],
  quote: Frame['quote'],
  subshell: Subshell,
): Frame {
  return {
    close,
    quote,
    word: '',
    redirect: false,
    stage: newStage(subshell),
    subshell,
    pipeline: [],
    pending: [],
    parens: 0,
    arithmetic: 0,
  };
}

/** Moves the frame, at the start of a command, into another subshell. */
function enter(frame: Frame, subshell: Subshell): void {
  frame.subshell = subshell;
  frame.stage = newStage(subshell);
}

function newStage(subshell: Subshell): Stage {
  return { words: [], heredocs: [], redirected: false, subshell };
}

/** Takes the number before a redirection, which is no word of the command. */
function takeDescriptor(frame: Frame): 'none' | 'stdout' | 'other' {
  if (!/^\d+$/.test(frame.word)) return 'none';
  const descriptor = Number(frame.word);
  frame.word = '';
  return descriptor === 1 ? 'stdout' : 'other';
}

/** Ends the word; the target of an output redirection is dropped, a write prints nothing. */
function endWord(frame: Frame): void {
  if (frame.word === '') return;
  if (frame.redirect) frame.redirect = false;
  else frame.stage.words.push(frame.word);
  frame.word = '';
}

/** The closing quote of a `$'…'` string, where a backslash escapes. */
function ansiQuoteEnd(text: string, from: number): number {
  for (let index = from; index < text.length; index += 1) {
    if (text[index] === '\\') index += 1;
    else if (text[index] === "'") return index;
  }
  return -1;
}

/** The end word after `<<`; a quoted one keeps the body from expanding. */
function heredocStart(
  text: string,
  from: number,
  stage: Stage,
): Pending | undefined {
  const match = /(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s;&|<>()'"\\])+)/y;
  match.lastIndex = from;
  const found = match.exec(text);
  if (found === null) return undefined;
  const word = found[2] ?? '';
  return {
    word: unquote(word),
    tabs: found[1] === '-',
    expands: !/['"\\]/.test(word),
    after: match.lastIndex,
    stage,
  };
}

/** The text of a word as the program gets it: quotes and escapes resolved. */
export function unquote(word: string): string {
  return word.replace(
    /\$'((?:\\[\s\S]|[^'\\])*)'|'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g,
    (
      _,
      ansi: string | undefined,
      single: string | undefined,
      double: string | undefined,
      escaped: string | undefined,
    ) =>
      ansi?.replace(/\\([\s\S])/g, (_escape, char: string) =>
        char === 'n' ? '\n' : char,
      ) ??
      single ??
      double?.replace(/\\([\\"$`])/g, '$1') ??
      escaped ??
      '',
  );
}

/** Where the body that starts at `from` ends, and where the line after it starts. */
function heredocEnd(
  text: string,
  from: number,
  heredoc: Pending,
): { start: number; after: number } | undefined {
  let start = from;
  while (start < text.length) {
    const newline = text.indexOf('\n', start);
    const end = newline === -1 ? text.length : newline;
    let first = start;
    if (heredoc.tabs) while (text[first] === '\t') first += 1;
    if (
      end - first === heredoc.word.length &&
      text.startsWith(heredoc.word, first)
    )
      return { start, after: Math.min(end + 1, text.length) };
    start = end + 1;
  }
  return undefined;
}

/** The line itself, outside every subshell. */
const LINE: Subshell = { id: 0, around: undefined };

export interface ShellRead {
  readonly pipelines: readonly (readonly Stage[])[];
  /** False when the line ends inside a quote, a substitution or a heredoc. */
  readonly complete: boolean;
}

/** One level of substitution. */
interface Frame {
  readonly close: '' | ')' | '`';
  quote: '' | '"';
  word: string;
  redirect: boolean;
  stage: Stage;
  pipeline: Stage[];
  readonly pending: Pending[];
  subshell: Subshell;
  parens: number;
  /** The `parens` level at which `((…))` opened, 0 outside: `<<` shifts there. */
  arithmetic: number;
}

interface Pending {
  readonly word: string;
  readonly tabs: boolean;
  readonly expands: boolean;
  readonly after: number;
  readonly stage: Stage;
}

/** One simple command: its words as written, without output redirections. */
export interface Stage {
  readonly words: string[];
  /** Its stdout goes somewhere else than to the next command. */
  redirected: boolean;
  /** The `(…)` or `$(…)` it runs in, or the line itself. */
  readonly subshell: Subshell;
  readonly heredocs: { readonly body: string; readonly expands: boolean }[];
}

/** A `(…)` or `$(…)` by a number of its own, linked and not copied, so deep nesting stays cheap. */
interface Subshell {
  readonly id: number;
  /** The one around it; undefined for the line itself. */
  readonly around: Subshell | undefined;
}
