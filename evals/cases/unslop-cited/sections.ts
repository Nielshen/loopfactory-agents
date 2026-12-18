/**
 * The parts of a self-check answer: a section is a heading line (`#`, a bold
 * line, or a short line ending in `:`) whose text matches, up to the next
 * heading outside a code fence. A `#` heading ends only at another `#`
 * heading or a bold line, so a line such as "From 31 sessions:" stays
 * inside. Its items are the unindented list items or sub-headings in it.
 */
const HEADING = /^(?:#{1,6}\s+.+|\*\*[^*]+\*\*:?\s*|[A-Z][^.]{0,60}:\s*)$/;
const MARKDOWN_HEADING = /^#{1,6}\s/;
const BOLD_LINE = /^\*\*[^*]+\*\*:?\s*$/;
const ITEM = /^(?:\d+[.)]\s|[-*]\s|#{3,6}\s)/;

export function section(answer: string, title: RegExp): string[] | undefined {
  const lines = answer.split('\n');
  const start = lines.findIndex(
    (line) => HEADING.test(line.trim()) && title.test(line),
  );
  if (start === -1) return undefined;
  const level = headingLevel(lines[start] ?? '');
  const markdown = MARKDOWN_HEADING.test(lines[start]?.trim() ?? '');
  const rest = lines.slice(start + 1);
  let fenced = false;
  const end = rest.findIndex((line) => {
    if (line.trim().startsWith('```')) fenced = !fenced;
    const heading = markdown
      ? MARKDOWN_HEADING.test(line.trim()) || BOLD_LINE.test(line.trim())
      : HEADING.test(line.trim());
    return !fenced && heading && headingLevel(line) <= level;
  });
  return end === -1 ? rest : rest.slice(0, end);
}

/**
 * Each item with the lines that belong to it: the lines right below it and,
 * after a blank line, the indented ones. An unindented paragraph after a
 * blank line is prose, not part of any item, up to the next item.
 */
export function items(lines: readonly string[]): string[] {
  const found: string[] = [];
  let open = false;
  let afterBlank = false;
  for (const line of lines) {
    if (line.trim() === '') {
      afterBlank = true;
      continue;
    }
    if (ITEM.test(line)) {
      found.push(line);
      open = true;
    } else if (afterBlank && !/^\s/.test(line)) open = false;
    else if (open) found[found.length - 1] += `\n${line}`;
    afterBlank = false;
  }
  return found;
}

function headingLevel(line: string): number {
  const hashes = /^(#{1,6})\s/.exec(line);
  return hashes?.[1]?.length ?? 2;
}
