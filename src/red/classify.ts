/**
 * Red for the right reason (docs/plan/tdd-loop.md, section 7, step 2): reads what the test runner
 * and the type checker wrote and says, per test, why it failed. Pure: the
 * outputs come in as text, so the tests replay recorded runs.
 *
 * Per test (Bun's JUnit report): a failure of type `AssertionError` whose
 * top stack frame (past `node:` and `bun:` internals) lies in the test file or
 * a test support file is red for the right reason. Rejected: a pass, a skip or
 * todo, a timeout, any other error, an assertion thrown by the code under test
 * (`assert.fail('not implemented')` in a stub), an assertion without a frame
 * (`expect.assertions`), and a `toThrow` that only caught a `TypeError`,
 * `ReferenceError`, `SyntaxError` or a "not implemented" error.
 *
 * Per file: a file the report does not hold could not be imported (Bun's
 * "Unhandled error between tests" names it on stderr), the runner crashed
 * before reporting it, or it holds no test. A type error in the file, a
 * type-checker error without a file, or a file outside the TypeScript program
 * (`tsc --noEmit --listFiles`) means it does not compile; an unhandled error
 * beside its tests is rejected too.
 */

/** The verdict over every requested test file. */
export function classify(input: RunnerOutput): RedResult {
  const tests = input.junit === undefined ? [] : parseJunit(input.junit);
  const unhandled = unhandledErrors(input.stderr, input.files);
  const compile = compileErrors(input.tsc, input.files);
  const files = input.files.map((file): FileResult => {
    const own = tests.filter((entry) => entry.file === file);
    const reasons = fileRejections(file, own.length, input, unhandled, compile);
    const rejection = reasons[0];
    if (rejection !== undefined)
      return {
        file,
        verdict: 'rejected',
        reason: rejection.reason,
        message: rejection.message,
      };
    const wrong = own.find((entry) => entry.outcome !== 'assertion');
    return wrong === undefined
      ? { file, verdict: 'red' }
      : {
          file,
          verdict: 'rejected',
          reason: wrong.outcome,
          message: `${wrong.name}: ${OUTCOME_TEXT[wrong.outcome]}`,
        };
  });
  const verdict =
    files.length > 0 && files.every((file) => file.verdict === 'red')
      ? 'red'
      : 'rejected';
  return {
    verdict,
    files,
    tests: tests.filter((entry) => input.files.includes(entry.file)),
  };
}

/**
 * The test cases of a Bun JUnit report, with the names of the `describe`
 * blocks around them (the outermost `testsuite` is the file).
 */
export function parseJunit(xml: string): TestResult[] {
  const results: TestResult[] = [];
  const suites: string[] = [];
  const tag = /<(\/?)(testsuite|testcase)\b([^>]*?)(\/?)>/g;
  for (let match = tag.exec(xml); match !== null; match = tag.exec(xml)) {
    const [, closing, name, attributeText = '', selfClosing] = match;
    if (name === 'testsuite') {
      if (closing === '/') suites.pop();
      else if (selfClosing !== '/')
        suites.push(attributes(attributeText).name ?? '');
      continue;
    }
    if (closing === '/') continue;
    const own = attributes(attributeText);
    let body = '';
    if (selfClosing !== '/') {
      const end = xml.indexOf('</testcase>', tag.lastIndex);
      body = end === -1 ? '' : xml.slice(tag.lastIndex, end);
      if (end !== -1) tag.lastIndex = end + '</testcase>'.length;
    }
    results.push({
      file: normalize(own.file ?? ''),
      name: [...suites.slice(1), own.name ?? ''].join(' > '),
      ...outcomeOf(body, normalize(own.file ?? '')),
    });
  }
  return results;
}

/**
 * Bun's "Unhandled error between tests" blocks on stderr, by file: a file
 * that cannot be imported or parsed, or an error thrown outside a test.
 */
export function unhandledErrors(
  stderr: string,
  files: readonly string[],
): Map<string, string> {
  const found = new Map<string, string>();
  let current: string | undefined;
  const lines = stderr.split('\n');
  for (const [index, line] of lines.entries()) {
    const header = /^(\S+\.[cm]?[jt]sx?):$/.exec(line)?.[1];
    if (header !== undefined) {
      current = files.includes(normalize(header))
        ? normalize(header)
        : undefined;
      continue;
    }
    if (
      current === undefined ||
      line.trim() !== '# Unhandled error between tests'
    )
      continue;
    const block = blockAfter(lines, index + 1);
    if (!found.has(current)) found.set(current, errorLine(block));
  }
  return found;
}

/**
 * Why each requested file does not compile, from `tsc --noEmit --pretty false
 * --listFiles` output: its first type error, an error that names no file
 * (a broken tsconfig, no inputs), or its absence from the listed program.
 * `undefined` output (no tsconfig) rejects nothing.
 */
export function compileErrors(
  tscOutput: string | undefined,
  files: readonly string[],
): Map<string, string> {
  const found = new Map<string, string>();
  if (tscOutput === undefined) return found;
  const listed = new Set<string>();
  let global: string | undefined;
  for (const line of tscOutput.split('\n')) {
    if (line.trim() === '' || /^\s/.test(line)) continue;
    const diagnostic = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line);
    if (diagnostic !== null) {
      const [, path = '', row, , code, message] = diagnostic;
      const file = normalize(path);
      if (files.includes(file) && !found.has(file))
        found.set(file, `${file}:${row} ${code}: ${message}`);
      continue;
    }
    const fileless = /^error (TS\d+): (.*)$/.exec(line);
    if (fileless !== null) global ??= `${fileless[1]}: ${fileless[2]}`;
    else listed.add(normalize(line.trim()));
  }
  for (const file of files) {
    if (found.has(file)) continue;
    if (global !== undefined)
      found.set(file, `the type checker failed: ${global}`);
    else if (!listed.has(file))
      found.set(
        file,
        `${file} is not in the TypeScript program (tsconfig include or exclude), so it is never type-checked`,
      );
  }
  return found;
}

/**
 * Runner output without the machine's paths, since the record is committed:
 * the repo root (as given and resolved) becomes relative, the home directory `~`.
 */
export function withoutPaths(
  text: string,
  paths: { readonly roots: readonly string[]; readonly home: string },
): string {
  let clean = text;
  for (const root of [...new Set(paths.roots)].toSorted(
    (a, b) => b.length - a.length,
  ))
    if (root !== '' && root !== '/') clean = clean.replaceAll(`${root}/`, '');
  if (paths.home === '' || paths.home === '/') return clean;
  const home = paths.home.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return clean.replaceAll(new RegExp(`${home}(?=/|$|[^\\w.-])`, 'gm'), '~');
}

function fileRejections(
  file: string,
  testCount: number,
  input: RunnerOutput,
  unhandled: ReadonlyMap<string, string>,
  compile: ReadonlyMap<string, string>,
): FileRejection[] {
  const reasons: FileRejection[] = [];
  const error = unhandled.get(file);
  if (testCount === 0 && error !== undefined)
    reasons.push({ reason: 'import', message: error });
  const typeError = compile.get(file);
  if (typeError !== undefined)
    reasons.push({ reason: 'compile', message: typeError });
  if (testCount > 0 && error !== undefined)
    reasons.push({
      reason: 'error',
      message: `unhandled error between tests: ${error}`,
    });
  if (testCount === 0 && error === undefined)
    reasons.push(
      input.timedOut
        ? {
            reason: 'timeout',
            message: `the test run was stopped after ${input.runLimitMs ?? 0} ms`,
          }
        : crashed(input)
          ? {
              reason: 'crash',
              message: `the runner stopped (${input.signal === '' ? `exit code ${input.exitCode}` : `signal ${input.signal}`}${input.junit === undefined ? ', no report' : ''}) before it reported this file`,
            }
          : {
              reason: 'no-tests',
              message: 'the runner reported no test in this file',
            },
    );
  return reasons;
}

/** A run that ended without a report, on a signal, or with an exit code a test run does not use. */
function crashed(input: RunnerOutput): boolean {
  return (
    input.junit === undefined ||
    input.signal !== '' ||
    (input.exitCode !== 0 && input.exitCode !== 1)
  );
}

function outcomeOf(
  body: string,
  file: string,
): Pick<TestResult, 'outcome' | 'message'> {
  if (/<skipped\b/.test(body)) return { outcome: 'skipped', message: '' };
  const failure = /<failure\b([^>]*?)(\/?)>/.exec(body);
  if (failure === null) return { outcome: 'passed', message: '' };
  const own = attributes(failure[1] ?? '');
  const type = own.type ?? 'Error';
  const message = (own.message ?? '').trimEnd();
  const text =
    failure[2] === '/'
      ? ''
      : unescapeXml(
          body
            .slice(failure.index + failure[0].length)
            .replace(/<\/failure>[\s\S]*$/, ''),
        );
  if (type === 'AssertionError') {
    const wrong = wrongReason(text, message, file);
    return wrong === undefined
      ? { outcome: 'assertion', message }
      : { outcome: 'error', message: `${wrong}: ${message}` };
  }
  if (type === 'TimeoutError') return { outcome: 'timeout', message };
  return { outcome: 'error', message: `${type}: ${message}` };
}

/**
 * Why an `AssertionError` is not red for the right reason, `undefined` when
 * it is: thrown outside the test, without a frame, or a `toThrow` that only
 * caught a runtime error of the code.
 */
function wrongReason(
  text: string,
  message: string,
  file: string,
): string | undefined {
  const top = [
    ...text.matchAll(/^\s*at (?:.*? \()?([^\s()]+?):\d+(?::\d+)?\)?\s*$/gm),
  ]
    .map((match) => normalize(match[1] ?? ''))
    .find((path) => !/^(?:node|bun):/.test(path));
  if (top === undefined) return 'an assertion with no stack frame in the test';
  if (top !== file && !isTestSupport(top))
    return `an assertion thrown in ${top}, not in the test`;
  const caught =
    /Received constructor: (TypeError|ReferenceError|SyntaxError)\b/.exec(
      message,
    )?.[1];
  if (caught !== undefined)
    return `toThrow caught a ${caught} of the code, not the expected error`;
  if (/Received message: .*not implemented/i.test(message))
    return 'toThrow caught a "not implemented" error of a stub';
  return undefined;
}

/**
 * A test support file: under a `test`, `tests`, `__tests__`, `fixtures`,
 * `__fixtures__`, `__mocks__`, `testing` or `test-utils` directory, or a
 * `*.test.*` / `*.spec.*` file. Red binds these beside the test file, and an
 * assertion thrown in one counts as thrown by the test.
 */
export function isTestSupport(path: string): boolean {
  const parts = normalize(path).split('/');
  const name = parts.at(-1) ?? '';
  return (
    parts.slice(0, -1).some((part) => SUPPORT_DIRS.has(part)) ||
    /\.(?:test|spec)\.[^/]+$/.test(name)
  );
}

/** A path as the runner and git print it: forward slashes, no leading `./`. */
export function normalize(path: string): string {
  return path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
}

function attributes(text: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of text.matchAll(/([\w:-]+)="([^"]*)"/g)) {
    const [, key = '', value = ''] = match;
    found[key] = unescapeXml(value);
  }
  return found;
}

function unescapeXml(text: string): string {
  return text.replaceAll(
    /&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
    (_, entity: string) => {
      const lower = entity.toLowerCase();
      if (lower.startsWith('#x'))
        return String.fromCodePoint(Number.parseInt(lower.slice(2), 16));
      if (lower.startsWith('#'))
        return String.fromCodePoint(Number.parseInt(lower.slice(1), 10));
      return XML_ENTITIES[lower] ?? '';
    },
  );
}

/** The lines between the two dashed rules that follow a block header. */
function blockAfter(lines: readonly string[], start: number): string[] {
  const rule = /^-{5,}$/;
  let index = start;
  while (index < lines.length && !rule.test(lines[index] ?? '')) index += 1;
  const block: string[] = [];
  for (
    index += 1;
    index < lines.length && !rule.test(lines[index] ?? '');
    index += 1
  )
    block.push(lines[index] ?? '');
  return block;
}

/** The `error: …` line of a block, or its first non-empty line. */
function errorLine(block: readonly string[]): string {
  const error = block.find((line) => /^(?:error|\w*Error):/.test(line));
  return (
    error ??
    block.find((line) => line.trim() !== '') ??
    'unhandled error'
  ).trim();
}

const XML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

const SUPPORT_DIRS = new Set([
  'test',
  'tests',
  '__tests__',
  'fixtures',
  '__fixtures__',
  '__mocks__',
  'testing',
  'test-utils',
]);

const OUTCOME_TEXT: Record<Outcome, string> = {
  assertion: 'fails on an assertion',
  passed: 'passes before any implementation exists',
  skipped: 'is skipped or todo',
  timeout: 'times out',
  error: 'fails on an error, not on an assertion in the test',
};

/** What one run of the test runner (and type checker) left behind. */
export interface RunnerOutput {
  /** The requested test files, repo-relative. */
  readonly files: readonly string[];
  /** Bun's JUnit report; `undefined` when the runner wrote none. */
  readonly junit: string | undefined;
  readonly stderr: string;
  /** `tsc --noEmit --pretty false --listFiles` output; `undefined` when the repo has no tsconfig. */
  readonly tsc: string | undefined;
  /** True when the whole run was stopped at its limit. */
  readonly timedOut: boolean;
  /** The runner's exit code, and the signal that ended it (`''` for none). */
  readonly exitCode: number;
  readonly signal: string;
  readonly runLimitMs?: number;
}

export interface RedResult {
  readonly verdict: Verdict;
  readonly files: readonly FileResult[];
  readonly tests: readonly TestResult[];
}

export interface FileResult {
  readonly file: string;
  readonly verdict: Verdict;
  /** Why the file is rejected: its own reason or the first test's outcome. */
  readonly reason?: FileReason | Outcome;
  readonly message?: string;
}

export interface TestResult {
  readonly file: string;
  /** `describe` names and the test name, joined with ` > `. */
  readonly name: string;
  readonly outcome: Outcome;
  /** The failure message; empty for a pass or skip. */
  readonly message: string;
}

interface FileRejection {
  readonly reason: FileReason;
  readonly message: string;
}

export type Verdict = 'red' | 'rejected';

export type Outcome = 'assertion' | 'passed' | 'skipped' | 'timeout' | 'error';

type FileReason =
  | 'import'
  | 'compile'
  | 'error'
  | 'crash'
  | 'no-tests'
  | 'timeout';
