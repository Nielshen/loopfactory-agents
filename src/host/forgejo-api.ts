/**
 * Requests to Forgejo 15's REST API, for `forgejo.ts`.
 *
 * The token (`FORGEJO_TOKEN`) is a header of these requests and nothing else:
 * no argument, no child's environment, no file. Redirects are not followed,
 * plain http never goes through a proxy, and the token is cut from every
 * answer before a message shows one, since Forgejo repeats a token it does
 * not know in its refusal.
 */
import { FORGEJO_TOKEN, GH_TIMEOUT_MS, isRecord } from '../check/shared.ts';
import { HostError } from './code-host.ts';
import type { User } from './code-host.ts';

/** The most a page holds by default; a server may give fewer. */
const PAGE = 50;
/** The most requests one list may take. */
const MAX_PAGES = 40;
/** So many empty pages in a row end a list with gaps. */
const EMPTY_PAGES = 3;

/**
 * The entries of a list, page by page, until all that the server counts are
 * read or a page holds what `until` looks for. When the count changes on the
 * way, entries have moved between pages: the list is read from the start
 * again. A list takes at most `MAX_PAGES` requests; a longer one is an error,
 * never a shorter list. A list with `gaps` counts its pages only and may leave
 * whole ones empty: it ends where several in a row are.
 */
export async function everyPage(
  server: Server,
  path: string,
  options: ListOptions = {},
): Promise<Entry[]> {
  const { query = '', until, entries: entriesOf } = options;
  let found: Entry[] = [];
  let read = 0;
  let total: number | undefined;
  let empty = 0;
  for (let tries = 0, page = 1; tries < MAX_PAGES; tries += 1, page += 1) {
    const url = `${path}?${query}limit=${PAGE}&page=${page}`;
    const { body, total: counted } = ok(await request(server, 'GET', url));
    const list = entriesOf === undefined ? body : entriesOf(body);
    if (!Array.isArray(list))
      throw new HostError(`GET ${path}`, 'returned an invalid list');
    const now = options.gaps === true ? Infinity : counted;
    if (total !== undefined && total !== now) {
      found = [];
      read = 0;
      page = 0;
      total = undefined;
      continue;
    }
    total = now;
    empty = list.length === 0 ? empty + 1 : 0;
    read += list.length;
    // Forgejo leaves a hole for an entry it could not load itself.
    const entries = list.filter(isRecord);
    if (options.noHoles === true && entries.length < list.length)
      throw new HostError(`GET ${path}`, 'returned an entry without content');
    found.push(...entries);
    if (until !== undefined && entries.some(until)) return found;
    if (empty === (options.gaps === true ? EMPTY_PAGES : 1) || read >= total)
      return found;
  }
  throw new HostError(
    `GET ${path}`,
    until === undefined
      ? `the list is longer than ${MAX_PAGES} pages; only so many are read`
      : `none found among the newest ${read}; no more are read`,
  );
}

/** `answer`, unless the server refused: then the error says what it said. */
export function ok(answer: Answer): Answer {
  if (answer.status >= 200 && answer.status < 300) return answer;
  const { method, path, status, message } = answer;
  const hint =
    status >= 300 && status < 400
      ? 'the repo has another address now; redirects are not followed'
      : message;
  throw new HostError(`${method} ${path}`, `${status} ${hint}`.trim());
}

/** One request; throws only when there is no answer, `NoAnswer` when the time ran out. */
export async function request(
  { api, env }: Server,
  method: 'DELETE' | 'GET' | 'PATCH' | 'POST',
  path: string,
  body?: unknown,
  timeoutMs = GH_TIMEOUT_MS,
): Promise<Answer> {
  const token = env[FORGEJO_TOKEN] ?? '';
  if (!/^[\w.~+/=-]+$/.test(token))
    throw new HostError(
      FORGEJO_TOKEN,
      token === '' ? 'not set' : 'not a token',
    );
  refuseProxy(api, env);
  const clean = (text: string): string =>
    text
      .replaceAll(token, '***')
      .replaceAll(/\p{Cc}+/gu, ' ')
      .slice(0, 300);
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${api}/${path}`, {
      method,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: 'application/json',
        Authorization: `token ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    text = await response.text();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const late = error instanceof Error && error.name === 'TimeoutError';
    throw new (late ? NoAnswer : HostError)(`${method} ${path}`, clean(reason));
  }
  const parsed = parseJson(text);
  const said = isRecord(parsed) ? parsed.message : undefined;
  return {
    method,
    path: path.replace(/\?.*/, ''),
    status: response.status,
    body: parsed,
    message: clean(
      typeof said === 'string' ? said : 'an answer that is not from Forgejo',
    ),
    total: Number(response.headers.get('x-total-count') ?? Infinity),
  };
}

/** Bun sends a plain http request, header and all, through `HTTP_PROXY`, to this machine too. */
function refuseProxy(api: string, env: Env): void {
  const { protocol, hostname, host } = new URL(api);
  const proxy = env.HTTP_PROXY || env.http_proxy;
  if (protocol !== 'http:' || proxy === undefined || proxy === '') return;
  // As Bun reads them: `no_proxy` alone counts when both are set.
  const direct = (env.no_proxy || env.NO_PROXY || '')
    .split(',')
    .map((name) => name.trim());
  if (![hostname, host, '*'].some((name) => direct.includes(name)))
    throw new HostError(
      'HTTP_PROXY',
      `the token would go to the proxy in the clear; add ${hostname} to NO_PROXY`,
    );
}

/** An account in an answer to `GET <path>`. */
export function userOf(path: string, value: unknown): User {
  if (
    !isRecord(value) ||
    typeof value.id !== 'number' ||
    typeof value.login !== 'string'
  )
    throw new HostError(`GET ${path}`, 'returned an invalid user');
  return { id: value.id, login: value.login };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The time for an answer ran out; what was asked for may have happened. */
export class NoAnswer extends HostError {}

interface ListOptions {
  /** More of the query, each part closed with `&`. */
  readonly query?: string;
  /** The list in an answer that is no list itself. */
  readonly entries?: (body: unknown) => unknown;
  /** An entry that is missing is an error. */
  readonly noHoles?: boolean;
  /** Entries are left out of a page after it was cut, and its total is its own. */
  readonly gaps?: boolean;
  /** Reading stops after the page with an entry like this. */
  readonly until?: (entry: Entry) => boolean;
}

type Entry = Record<string, unknown>;

export interface Server {
  readonly cwd: string;
  readonly env: Env;
  /** The address of the API, up to `/api/v1`. */
  readonly api: string;
  /** `owner/name`. */
  readonly repo: string;
  /** Hears which of several PRs a branch stands for. */
  readonly warn?: ((line: string) => void) | undefined;
  /** The user IDs whose work may land, when not every member's may. */
  readonly trustedAccounts?: readonly number[] | undefined;
  /** Waits between two looks at the server; replaced in tests. */
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
}

type Env = Readonly<Record<string, string | undefined>>;

export interface Answer {
  readonly method: string;
  /** Without its query. */
  readonly path: string;
  readonly status: number;
  /** The parsed JSON; undefined when it is none. */
  readonly body: unknown;
  /** What the server says, without the token. */
  readonly message: string;
  /** How many entries a list has over all pages. */
  readonly total: number;
}
