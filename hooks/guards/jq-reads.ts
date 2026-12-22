/**
 * What a `jq` call reads, for the secret guard: whether its filter uses the
 * environment, and its files. A filter names fields freely (`.env`,
 * `{name, env}`, `"env"`), so a pattern on the whole command cannot tell
 * them from the `env` builtin.
 */

/** Options and how many words after them belong to them. */
const OPTION_VALUES: Readonly<Record<string, number>> = {
  '--arg': 2,
  '--argjson': 2,
  '--slurpfile': 2,
  '--rawfile': 2,
  '--indent': 1,
  '-L': 1,
};
const FILE_OPTIONS = ['--slurpfile', '--rawfile'];
/** The filter comes from a file, so no operand is one. */
const FILTER_FILE = /^(?:-[a-zA-Z]*f|--from-file)$/;
/** A string, a bracket, a separator, or the environment as `$ENV` or `env`. */
const TOKENS = /"(?:\\[\s\S]|[^"\\])*"|[{}()[\]]|\$ENV\b|(?<![\w.$@])env\b/g;
/** An interpolation in a string that uses the environment. */
const INTERPOLATED = /\\\([^"]*(?:\$ENV|(?<![\w.$@])env)\b/;

/** The words of a `jq` call without the program, quotes resolved. */
export function jqReads(words: readonly string[]): {
  environment: boolean;
  files: string[];
} {
  const files: string[] = [];
  let filter: string | undefined;
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? '';
    if (word === '<') {
      index += 1;
      files.push(words[index] ?? '');
    } else if (word === '-' || !word.startsWith('-')) {
      if (filter === undefined) filter = word;
      else files.push(word);
    } else if (FILTER_FILE.test(word)) filter ??= '';
    else {
      const values = OPTION_VALUES[word] ?? 0;
      if (FILE_OPTIONS.includes(word)) files.push(words[index + 2] ?? '');
      index += values;
    }
  }
  return { environment: readsEnvironment(filter ?? ''), files };
}

function readsEnvironment(filter: string): boolean {
  const open: string[] = [];
  for (const match of filter.matchAll(TOKENS)) {
    const [token] = match;
    if (token.startsWith('"')) {
      if (INTERPOLATED.test(token)) return true;
    } else if ('{(['.includes(token)) open.push(token);
    else if ('})]'.includes(token)) open.pop();
    else if (token === '$ENV') return true;
    else if (!isKey(filter, match.index, token.length, open.at(-1)))
      return true;
  }
  return false;
}

/** `{env}`, `{name, env}` and `{env: …}` name a key. */
function isKey(
  filter: string,
  index: number,
  length: number,
  bracket: string | undefined,
): boolean {
  return (
    bracket === '{' &&
    /[{,]\s*$/.test(filter.slice(0, index)) &&
    /^\s*[,:}]/.test(filter.slice(index + length))
  );
}
