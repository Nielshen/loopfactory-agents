/**
 * Issue drafts for `loopfactory issues`: markdown files with frontmatter in
 * the product's drafts folder, and the settings of the `issues` section of
 * `harness.config.ts`.
 */
import { isRecord } from '../check/shared.ts';

const DEFAULT_DIR = 'docs/issues';
const DEFAULT_TYPE = 'Issue';
const LABEL_COLOR = /^[0-9a-fA-F]{6}$/;

/** The settings of the `issues` section; throws on a malformed one. */
export function issueSettings(section: unknown): IssueSettings {
  if (section === undefined)
    return { dir: DEFAULT_DIR, type: DEFAULT_TYPE, labels: [], authors: [] };
  if (!isRecord(section))
    throw new Error('issues in harness.config.ts must be an object');
  const {
    dir = DEFAULT_DIR,
    type = DEFAULT_TYPE,
    labels = [],
    authors = [],
  } = section;
  if (typeof dir !== 'string' || dir === '' || dir.startsWith('/'))
    throw new Error('issues.dir must be a folder inside the repo');
  if (typeof type !== 'string' || type === '')
    throw new Error('issues.type must be a non-empty string');
  if (!Array.isArray(labels))
    throw new Error('issues.labels must be a list of labels');
  if (
    !Array.isArray(authors) ||
    !authors.every((author) => typeof author === 'string' && author !== '')
  )
    throw new Error('issues.authors must be a list of GitHub logins');
  return {
    dir,
    type,
    labels: labels.map(labelOf),
    authors: authors.map(String),
  };
}

/** The frontmatter and body of a draft; throws when the frontmatter is missing or incomplete. */
export function parseFrontmatter(
  raw: string,
  issueType = DEFAULT_TYPE,
): ParsedDraft {
  const lines = raw.split('\n');
  if (lines[0]?.trim() !== '---')
    throw new Error('missing opening frontmatter (expected leading ---)');
  const end = lines.findIndex(
    (line, index) => index > 0 && line.trim() === '---',
  );
  if (end === -1) throw new Error('unterminated frontmatter');
  let fm: Frontmatter = { id: '', title: '', labels: [] };
  for (const line of lines.slice(1, end)) {
    const at = line.indexOf(': ');
    if (at === -1) continue;
    const key = line.slice(0, at).trim();
    const value = line.slice(at + 2).trim();
    if (key === 'id') fm = { ...fm, id: value };
    else if (key === 'title') fm = { ...fm, title: unquote(value) };
    else if (key === 'type') fm = { ...fm, type: value };
    else if (key === 'milestone' && value.length > 0)
      fm = { ...fm, milestone: unquote(value) };
    else if (key === 'labels') fm = { ...fm, labels: parseLabels(value) };
  }
  if (
    (fm.type === issueType || fm.type === undefined) &&
    (fm.id === '' || fm.title === '')
  )
    throw new Error('frontmatter missing required field: id and title');
  return {
    fm,
    body: lines
      .slice(end + 1)
      .join('\n')
      .trim(),
  };
}

/** A bracketed YAML list of labels, with one pair of quotes removed from each. */
export function parseLabels(value: string): string[] {
  const inner = value.replace(/^\[/, '').replace(/\]$/, '').trim();
  if (inner === '') return [];
  return inner
    .split(',')
    .map((label) => unquote(label.trim()))
    .filter((label) => label.length > 0);
}

export function actionFor(state: string | undefined): IssueAction {
  if (state === 'closed') return 'closed';
  return state === 'open' ? 'update' : 'create';
}

/** The hidden marker an issue body carries, so the same draft maps to the same issue. */
export function markerFor(id: string): string {
  return `<!-- sync-id: ${id} -->`;
}

/** The issue records of a `gh api --paginate --slurp` listing, pull requests left out. */
export function issueRecords(value: unknown): RemoteIssue[] {
  if (!Array.isArray(value)) throw new Error('invalid GitHub issue listing');
  const records: unknown[] = value.flat();
  const issues: RemoteIssue[] = [];
  for (const record of records) {
    if (
      !isRecord(record) ||
      typeof record.number !== 'number' ||
      typeof record.state !== 'string' ||
      (record.body !== null && typeof record.body !== 'string')
    )
      throw new Error('invalid GitHub issue record');
    if ('pull_request' in record) continue;
    const login = isRecord(record.user) ? record.user.login : undefined;
    issues.push({
      number: record.number,
      state: record.state,
      body: typeof record.body === 'string' ? record.body : '',
      author: typeof login === 'string' ? login : '',
      association:
        typeof record.author_association === 'string'
          ? record.author_association
          : '',
    });
  }
  return issues;
}

/** Strips one pair of matching YAML quotes, which GitHub would show literally. */
function unquote(value: string): string {
  return value.replace(/^(['"])(.*)\1$/, '$2');
}

function labelOf(value: unknown): Label {
  if (
    !isRecord(value) ||
    typeof value.name !== 'string' ||
    value.name === '' ||
    typeof value.color !== 'string' ||
    !LABEL_COLOR.test(value.color) ||
    (value.description !== undefined && typeof value.description !== 'string')
  )
    throw new Error(
      'each of issues.labels needs a name, a six-digit hex color and an optional description',
    );
  return {
    name: value.name,
    color: value.color,
    description: typeof value.description === 'string' ? value.description : '',
  };
}

export type IssueAction = 'create' | 'update' | 'closed';

export interface IssueSettings {
  /** The drafts folder, relative to the repo root; only its top level is read. */
  readonly dir: string;
  /** The frontmatter `type` that marks a file as an issue draft. */
  readonly type: string;
  /** Labels created or updated before any issue is written. */
  readonly labels: readonly Label[];
  /** Logins besides the repo's owners, members and collaborators whose issues sync may match. */
  readonly authors: readonly string[];
}

interface Label {
  readonly name: string;
  readonly description: string;
  readonly color: string;
}

export interface ParsedDraft {
  readonly fm: Frontmatter;
  readonly body: string;
}

interface Frontmatter {
  readonly type?: string;
  readonly id: string;
  readonly title: string;
  readonly milestone?: string;
  readonly labels: readonly string[];
}

export interface RemoteIssue {
  readonly number: number;
  readonly state: string;
  readonly body: string;
  /** The author's login; empty when GitHub gave none. */
  readonly author: string;
  /** The author's relation to the repo (`OWNER`, `MEMBER`, `COLLABORATOR`, ...). */
  readonly association: string;
}
