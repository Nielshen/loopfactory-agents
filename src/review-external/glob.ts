/**
 * Whether a glob can name `..`, an absolute path or the home folder. The
 * braces and classes of a glob can spell those without writing them
 * (`.{.,x}`, `[.][.]`), so each brace alternative is judged on its own, a
 * class counts as every character it may match, and what cannot be judged
 * counts as leaving.
 */
export function globMayLeave(glob: string): boolean {
  const alternatives = expandBraces(glob);
  return (
    alternatives === undefined ||
    alternatives.some(
      (path) =>
        // The caller judges a glob that starts with `/` by its folder.
        (path.startsWith('/') && !glob.startsWith('/')) ||
        /[,\s]\/|~/u.test(path) ||
        /[@+?!*]\(/u.test(path) ||
        plainDots(path)
          .split(/[/,\s]/u)
          .some(mayBeParent),
    )
  );
}

/** More alternatives than any glob of a review needs. */
const MAX_ALTERNATIVES = 512;

/** Every alternative of the braces; `undefined` when there are too many. */
function expandBraces(glob: string): string[] | undefined {
  const done: string[] = [];
  const open = [glob];
  while (open.length > 0) {
    if (open.length + done.length > MAX_ALTERNATIVES) return undefined;
    const text = open.pop() ?? '';
    // The innermost pair, so an alternative never holds a brace.
    const match = /\{([^{}]*)\}/u.exec(text);
    if (match === null) done.push(text);
    else
      for (const part of (match[1] ?? '').split(','))
        open.push(
          text.slice(0, match.index) +
            part +
            text.slice(match.index + match[0].length),
        );
  }
  return done;
}

/** The glob with `.` for each class that matches a dot, `x` for any other. */
function plainDots(path: string): string {
  return path
    .replaceAll('\\', '')
    .replace(/\[([!^]?)(\]?[^\]]*)\]/gu, (_class, not: string, set: string) =>
      not !== '' || classHasDot(set) ? '.' : 'x',
    );
}

/** Whether a path segment can match `..`; a wildcard never does. */
function mayBeParent(dots: string): boolean {
  return /^[.?]{2}$/u.test(dots) && dots !== '??';
}

function classHasDot(set: string): boolean {
  if (set.includes('.') || set.includes('[:')) return true;
  return [...set.matchAll(/(.)-(.)/gu)].some(
    ([, from = '', to = '']) => from <= '.' && '.' <= to,
  );
}
