/**
 * The usage table: counts per item, per repo and per window of days, from
 * the merged daily counts. Names and numbers only.
 */
import type { CountEntry, Counts } from './state.ts';
import type { Kind } from './transcript.ts';

const TITLES = {
  skill: 'Skills',
  agent: 'Agents',
  command: 'Commands',
  mcp: 'MCP tools (per server, then per tool)',
  cli: 'CLI verbs',
  session: 'Repos (days with a session, sessions)',
} satisfies Record<Kind, string>;
const ITEM_KINDS: readonly Kind[] = ['skill', 'agent', 'command', 'mcp', 'cli'];
const MS_PER_DAY = 86_400_000;
const MCP_NAME = /^mcp__(.+?)__(.+)$/;

/** `count` windows of `days` days each, the first ending on `today` (UTC). */
export function windows(today: Date, days: number, count: number): Window[] {
  const end = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
  );
  return Array.from({ length: count }, (_, index) => {
    const to = end - index * days * MS_PER_DAY;
    return { from: dayOf(to - (days - 1) * MS_PER_DAY), to: dayOf(to) };
  });
}

/** The report lines for the given windows, optionally for one repo only. */
export function report(
  counts: Counts,
  spans: readonly Window[],
  repo?: string,
): string[] {
  const entries = [...counts.values()].filter(
    (entry) => repo === undefined || entry.repo === repo,
  );
  const lines = spans.map(
    (span, index) => `w${index + 1}: ${span.from}..${span.to}`,
  );
  const labels = spans.map((_, index) => `w${index + 1}`);
  lines.push(
    '',
    TITLES.session,
    ...table(sessionRows(entries, spans), ['', ...labels]),
  );
  for (const kind of ITEM_KINDS) {
    const rows = itemRows(
      entries.filter((entry) => entry.kind === kind),
      spans,
      kind,
    );
    const header = ['', ...labels, 'by repo in w1'];
    lines.push('', TITLES[kind], ...table(rows, header, spans.length));
  }
  return lines;
}

function sessionRows(
  entries: readonly CountEntry[],
  spans: readonly Window[],
): string[][] {
  const sessions = entries.filter((entry) => entry.kind === 'session');
  const repos = [...new Set(sessions.map((entry) => entry.repo))].toSorted();
  const rows = repos.map((name) => {
    const mine = sessions.filter((entry) => entry.repo === name);
    const cells = spans.map((span) => {
      const inSpan = mine.filter((entry) => within(entry, span));
      const days = new Set(inSpan.map((entry) => entry.day)).size;
      return `${days} d, ${sum(inSpan)} s`;
    });
    return { name, cells, first: sum(mine.filter((e) => within(e, spans[0]))) };
  });
  return rows
    .toSorted((a, b) => b.first - a.first || a.name.localeCompare(b.name))
    .map((row) => [`  ${row.name}`, ...row.cells]);
}

function itemRows(
  entries: readonly CountEntry[],
  spans: readonly Window[],
  kind: Kind,
): string[][] {
  if (kind !== 'mcp') return groupRows(entries, spans, (item) => item, '  ');
  const rows: string[][] = [];
  const servers = groupRows(entries, spans, (item) => serverOf(item), '  ');
  for (const server of servers) {
    rows.push(server);
    const name = server[0]?.trim() ?? '';
    const tools = entries.filter((entry) => serverOf(entry.item) === name);
    rows.push(...groupRows(tools, spans, (item) => toolOf(item), '    '));
  }
  return rows;
}

/** One row per group: its name, its count per window, its repos in the first window. */
function groupRows(
  entries: readonly CountEntry[],
  spans: readonly Window[],
  group: (item: string) => string,
  indent: string,
): string[][] {
  const names = [...new Set(entries.map((entry) => group(entry.item)))];
  const rows = names.map((name) => {
    const mine = entries.filter((entry) => group(entry.item) === name);
    const counts = spans.map((span) =>
      sum(mine.filter((entry) => within(entry, span))),
    );
    return { name, counts, repos: repoSplit(mine, spans[0]) };
  });
  return rows
    .filter((row) => row.counts.some((value) => value > 0))
    .toSorted(
      (a, b) =>
        (b.counts[0] ?? 0) - (a.counts[0] ?? 0) || a.name.localeCompare(b.name),
    )
    .map((row) => [
      `${indent}${row.name}`,
      ...row.counts.map(String),
      row.repos,
    ]);
}

function repoSplit(
  entries: readonly CountEntry[],
  span: Window | undefined,
): string {
  const byRepo = new Map<string, number>();
  for (const entry of entries)
    if (within(entry, span))
      byRepo.set(entry.repo, (byRepo.get(entry.repo) ?? 0) + entry.count);
  return [...byRepo]
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, value]) => `${name} ${value}`)
    .join(', ');
}

function table(
  body: readonly string[][],
  header: readonly string[],
  windowCount = 0,
): string[] {
  if (body.length === 0) return ['  (none)'];
  const rows = [header, ...body];
  const widths: number[] = [];
  for (const row of rows)
    for (const [index, cell] of row.entries())
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
  return rows.map((row) =>
    row
      .map((cell, index) => {
        const width = widths[index] ?? 0;
        const numeric = index > 0 && index <= windowCount;
        return numeric ? cell.padStart(width) : cell.padEnd(width);
      })
      .join('  ')
      .trimEnd(),
  );
}

function serverOf(item: string): string {
  return MCP_NAME.exec(item)?.[1] ?? item;
}

function toolOf(item: string): string {
  return MCP_NAME.exec(item)?.[2] ?? item;
}

function within(entry: CountEntry, span: Window | undefined): boolean {
  return span !== undefined && entry.day >= span.from && entry.day <= span.to;
}

function sum(entries: readonly CountEntry[]): number {
  return entries.reduce((total, entry) => total + entry.count, 0);
}

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** A span of UTC days, both ends included (`YYYY-MM-DD`). */
export interface Window {
  from: string;
  to: string;
}
