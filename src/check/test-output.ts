/**
 * The part of a failed `bun test` run that says why it failed: each failing
 * test's error block under its file, any error raised between tests, and the
 * closing counts. A run of hundreds of passing tests otherwise pushes the
 * assertion out of the lines `check` prints.
 */

const RESULT = /^\s*\((pass|fail|skip|todo)\) /;
const FILE = /^(?:##\[group\])?(\S.*\.(?:test|spec)\.[cm]?[jt]sx?):$/;
const GROUP_END = /^##\[endgroup\]$/;
/** Bun's closing lists: `2 tests failed:`, `3 tests skipped:`. */
const SUMMARY_LIST = /^\s*\d+ tests? \w+:$/;
const ERROR = /^\s*(?:error:|\w*Error\b|# Unhandled error)/;

/** The failing tests' blocks and the closing counts; the whole output when it holds no such block. */
export function testFailures(output: string): string {
  const shown: string[] = [];
  let file: string | undefined;
  let headerShown = false;
  let inSummary = false;
  let block: string[] = [];
  const flush = (keep: boolean): void => {
    if (keep && block.some((line) => line.trim() !== '')) {
      if (file !== undefined && !headerShown) {
        shown.push(file);
        headerShown = true;
      }
      shown.push(...block);
    }
    block = [];
  };
  for (const line of output.split('\n')) {
    const header = FILE.exec(line)?.[1];
    if (header !== undefined && !inSummary) {
      flush(block.some((text) => ERROR.test(text)));
      file = `${header}:`;
      headerShown = false;
    } else if (GROUP_END.test(line)) {
      flush(block.some((text) => ERROR.test(text)));
    } else if (SUMMARY_LIST.test(line)) {
      flush(block.some((text) => ERROR.test(text)));
      inSummary = true;
      file = undefined;
    } else if (RESULT.exec(line)?.[1] === 'fail') {
      if (inSummary) continue;
      block.push(line);
      flush(true);
    } else if (RESULT.test(line)) {
      flush(!inSummary && block.some((text) => ERROR.test(text)));
    } else {
      block.push(line);
    }
  }
  const failures = shown.length;
  flush(true);
  return failures === 0 ? output : shown.join('\n');
}

/** The failing tests whose blocks lie before the last `shown` lines, by name: a cut output must not hide one. */
export function cutFailures(output: string, shown: number): string[] {
  const names = output
    .trimEnd()
    .split('\n')
    .slice(0, -shown)
    .filter((line) => RESULT.exec(line)?.[1] === 'fail');
  return names.length === 0 ? [] : ['cut above, failed too:', ...names, ''];
}
