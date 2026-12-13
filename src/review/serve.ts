/**
 * The review app: `loopfactory review` (look-review skill). The owner answers
 * rounds of options one question per screen; agents read the answers.
 *
 * Binds 127.0.0.1 only and answers only requests addressed to 127.0.0.1 or
 * localhost (no DNS rebinding). Rounds are JSON manifests under
 * `<root>/rounds/<round-id>.json` (types.ts, ReviewRound); every change of an
 * answer appends a line to `<root>/answers.jsonl`. Images and clips are
 * served only from inside the image roots (config.ts).
 *
 * Routes
 *   GET  /                          the page (hash routes: #/, #/rounds, #/r/<round>/<n>, #/summary/<round>)
 *   GET  /app.js                    the page script (page/app.ts, bundled per request)
 *   GET  /api/config                { root, imageRoots, port }: where to write rounds and images
 *   GET  /api/rounds                [{ id, order, title, questions, answered }]
 *   GET  /api/rounds/:id            the manifest (evolve questions get their options filled in)
 *   GET  /api/answers?round=<id>    { latest: { [question]: ReviewAnswer }, all: ReviewAnswer[] }
 *   POST /api/answers               ReviewAnswer without timestamp → appended
 *   GET  /api/reach?url=<u>         { ok } for a page URL on 127.0.0.1 / localhost
 *   GET  /img?path=<absolute>       an image or clip (.webm, .mp4) inside the image
 *                                   roots, else 403; honours a single `Range`
 *                                   (206, or 416 past the end) for seeking
 *   POST /api/evolve/next           { round, question, pick } → { question, index };
 *                                   idempotent: an existing next generation is returned
 * Another method on a route is 405. POST bodies must be `application/json`
 * and a POST with an `Origin` other than this server's is 403, so another
 * site cannot post. Responses carry `Cross-Origin-Resource-Policy: same-origin`.
 */
import path from 'node:path';
import type { Io } from '../check.ts';
import { latestOf, parseAnswer } from './answers.ts';
import type { ReviewConfig } from './config.ts';
import { nextGeneration } from './evolve.ts';
import { byteRange, isLocalHost, isLocalUrl, mediaInside } from './guard.ts';
import {
  appendAnswer,
  freshSeed,
  listRounds,
  readAnswers,
  readRound,
  writeRound,
} from './store.ts';

const PAGE_DIR = path.join(import.meta.dir, 'page');
const SAME_ORIGIN = { 'cross-origin-resource-policy': 'same-origin' } as const;
const NO_STORE = { ...SAME_ORIGIN, 'cache-control': 'no-store' } as const;

/** Serves the app on 127.0.0.1; the caller stops the server. */
export function serveReview(
  config: ReviewConfig,
  io: Io,
): Bun.Server<undefined> {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: config.port,
    fetch: reviewHandler(config),
  });
  io.log(
    `Review: http://127.0.0.1:${String(server.port)}/\n  rounds:  ${config.roundsDir}\n  answers: ${config.answersFile}\n  media from: ${config.imageRoots.join(', ')}`,
  );
  return server;
}

/** The request handler for `config`; exported for tests. */
export function reviewHandler(
  config: ReviewConfig,
): (request: Request) => Promise<Response> {
  const inOrder = serial();
  return async (request) => {
    // Bun builds the URL from the Host header.
    const url = new URL(request.url);
    if (!isLocalHost(url.host, config.port)) return text('forbidden host', 403);
    const route = routeFor(config, url.pathname, inOrder);
    if (route === undefined) return text('not found', 404);
    const method = request.method;
    const handle =
      method === 'GET' ? route.GET : method === 'POST' ? route.POST : undefined;
    if (handle === undefined)
      return text('method not allowed', 405, {
        allow: Object.keys(route).join(', '),
      });
    if (method === 'POST') {
      const origin = request.headers.get('origin');
      if (origin !== null && origin !== url.origin)
        return text('forbidden origin', 403);
    }
    return handle(request, url);
  };
}

/** Runs `task` after every task queued before it, so read-modify-writes never interleave. */
function serial(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (task) => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}

/** The route for `pathname`, or undefined when there is none. */
function routeFor(
  config: ReviewConfig,
  pathname: string,
  inOrder: <T>(task: () => Promise<T>) => Promise<T>,
): Route | undefined {
  const page = (): Response =>
    new Response(Bun.file(path.join(PAGE_DIR, 'index.html')), {
      headers: { ...NO_STORE, 'content-type': 'text/html;charset=utf-8' },
    });
  if (pathname === '/' || pathname === '/index.html') return { GET: page };
  if (pathname === '/app.js') return { GET: bundle };
  if (pathname === '/img')
    return {
      GET: (request, url) =>
        serveMedia(
          config,
          url.searchParams.get('path') ?? '',
          request.headers.get('range'),
        ),
    };
  if (pathname === '/api/config')
    return {
      GET: () =>
        json({
          root: config.root,
          imageRoots: config.imageRoots,
          port: config.port,
        }),
    };
  if (pathname === '/api/rounds')
    return { GET: async () => json(await listRounds(config)) };
  if (pathname.startsWith('/api/rounds/'))
    return {
      GET: () =>
        inOrder(() => getRound(config, pathname.slice('/api/rounds/'.length))),
    };
  if (pathname === '/api/answers')
    return {
      GET: (_, url) => getAnswers(config, url.searchParams.get('round')),
      POST: (request) => postAnswer(config, request),
    };
  if (pathname === '/api/reach')
    return {
      GET: async (_, url) =>
        json({ ok: await reachable(url.searchParams.get('url') ?? '') }),
    };
  if (pathname === '/api/evolve/next')
    return {
      POST: (request) => inOrder(() => postEvolveNext(config, request)),
    };
  return undefined;
}

async function reachable(url: string): Promise<boolean> {
  if (!isLocalUrl(url)) return false;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(1500),
      redirect: 'manual',
    });
    return res.status < 500;
  } catch {
    return false;
  }
}

async function bundle(): Promise<Response> {
  const result = await Bun.build({
    entrypoints: [path.join(PAGE_DIR, 'app.ts')],
    target: 'browser',
  });
  const out = result.outputs[0];
  if (!result.success || out === undefined) {
    const message = result.logs.map((log) => log.message).join('\n');
    // JavaScript, not text: a module script of another type never runs.
    return script(
      `const pre = document.createElement('pre');
pre.textContent = ${JSON.stringify(`Page build failed:\n${message}`)};
document.body.replaceChildren(pre);`,
    );
  }
  return script(await out.text());
}

function script(body: string): Response {
  return new Response(body, {
    headers: { ...NO_STORE, 'content-type': 'text/javascript;charset=utf-8' },
  });
}

function serveMedia(
  config: ReviewConfig,
  requested: string,
  range: string | null,
): Response {
  const hit = mediaInside(requested, config.imageRoots);
  if (hit === undefined) return text('forbidden', 403);
  const file = Bun.file(hit.file);
  const headers = {
    ...SAME_ORIGIN,
    'content-type': hit.type,
    'cache-control': 'private, max-age=60',
    'x-content-type-options': 'nosniff',
    'accept-ranges': 'bytes',
  };
  const part = byteRange(range, file.size);
  if (part === undefined) return new Response(file, { headers });
  if (part === 'unsatisfiable')
    return text('range not satisfiable', 416, {
      'content-range': `bytes */${String(file.size)}`,
    });
  return new Response(file.slice(part.start, part.end + 1), {
    status: 206,
    headers: {
      ...headers,
      'content-range': `bytes ${String(part.start)}-${String(part.end)}/${String(file.size)}`,
    },
  });
}

function text(
  body: string,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(body, {
    status,
    headers: {
      ...NO_STORE,
      ...headers,
      'content-type': 'text/plain;charset=utf-8',
    },
  });
}

async function getRound(config: ReviewConfig, raw: string): Promise<Response> {
  let id: string;
  try {
    id = decodeURIComponent(raw);
  } catch {
    return json({ error: 'no such round' }, 404);
  }
  const round = await readRound(config, id);
  return round ? json(round) : json({ error: 'no such round' }, 404);
}

async function getAnswers(
  config: ReviewConfig,
  round: string | null,
): Promise<Response> {
  const all = await readAnswers(config);
  if (round === null) return json({ latest: {}, all });
  return json({
    latest: latestOf(all, round),
    all: all.filter((answer) => answer.round === round),
  });
}

async function postAnswer(
  config: ReviewConfig,
  request: Request,
): Promise<Response> {
  const answer = parseAnswer(await jsonBody(request));
  if (answer === undefined)
    return json({ error: 'round and question required' }, 400);
  appendAnswer(config, answer);
  return json(answer);
}

async function postEvolveNext(
  config: ReviewConfig,
  request: Request,
): Promise<Response> {
  const { round: roundId, question, pick } = record(await jsonBody(request));
  const round =
    typeof roundId === 'string' ? await readRound(config, roundId) : undefined;
  const at = round?.questions.findIndex((q) => q.id === question) ?? -1;
  const current = round?.questions[at];
  if (round === undefined || current?.type !== 'evolve')
    return json({ error: 'no such evolve question' }, 404);
  const next =
    typeof pick === 'string'
      ? nextGeneration(current, pick, freshSeed())
      : undefined;
  if (next === undefined)
    return json({ error: 'pick not among the options' }, 400);
  // Asked twice (a double click, a second tab): the generation bred first
  // stays, so answers keyed by its id never mix two option sets.
  const existing = round.questions.findIndex((q) => q.id === next.id);
  if (existing !== -1)
    return json({ question: round.questions[existing], index: existing });
  round.questions.splice(at + 1, 0, next);
  await writeRound(config, round);
  return json({ question: next, index: at + 1 });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...NO_STORE, 'content-type': 'application/json;charset=utf-8' },
  });
}

/** The JSON body of a POST, or undefined when it is not `application/json`. */
async function jsonBody(request: Request): Promise<unknown> {
  const type = request.headers.get('content-type') ?? '';
  if (!type.toLowerCase().startsWith('application/json')) return undefined;
  return request.json().catch(() => undefined);
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

/** A route's handlers by HTTP method, keyed as the `Allow` header spells them. */
type Route = Partial<Record<'GET' | 'POST', Handler>>;

type Handler = (request: Request, url: URL) => Promise<Response> | Response;
