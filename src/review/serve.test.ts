import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reviewConfig } from './config.ts';
import { reviewHandler } from './serve.ts';
import { writeRound } from './store.ts';
import type { ReviewQuestion } from './types.ts';

const repo = mkdtempSync(join(tmpdir(), 'lf-test-review-serve-'));
const config = reviewConfig({ root: 'review', port: 3199 }, repo);
const handle = reviewHandler(config);
const media = join(config.root, 'media');
mkdirSync(media);
const image = join(media, 'a.png');
writeFileSync(image, 'png');
const clip = join(media, 'intro.webm');
writeFileSync(clip, '0123456789');
writeFileSync(join(repo, 'secret.png'), 'png');
afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
});

function get(path: string, host = '127.0.0.1:3199'): Promise<Response> {
  return handle(new Request(`http://${host}${path}`));
}

function post(
  path: string,
  body: unknown,
  type = 'application/json',
  origin?: string,
) {
  const headers: Record<string, string> = { 'content-type': type };
  if (origin !== undefined) headers.origin = origin;
  return handle(
    new Request(`http://127.0.0.1:3199${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }),
  );
}

describe('review server', () => {
  test('serves an image inside the root and refuses traversal', async () => {
    expect((await get(`/img?path=${encodeURIComponent(image)}`)).status).toBe(
      200,
    );
    const escape = `${media}/../../secret.png`;
    expect((await get(`/img?path=${encodeURIComponent(escape)}`)).status).toBe(
      403,
    );
    const doubled = encodeURIComponent(encodeURIComponent(escape));
    expect((await get(`/img?path=${doubled}`)).status).toBe(403);
    expect((await get('/img')).status).toBe(403);
  });

  test('serves a clip whole or by byte range for seeking', async () => {
    const url = `/img?path=${encodeURIComponent(clip)}`;
    const whole = await get(url);
    expect(whole.status).toBe(200);
    expect(whole.headers.get('content-type')).toBe('video/webm');
    expect(whole.headers.get('accept-ranges')).toBe('bytes');
    expect(await whole.text()).toBe('0123456789');
    const ranged = (range: string) =>
      handle(
        new Request(`http://127.0.0.1:3199${url}`, { headers: { range } }),
      );
    const part = await ranged('bytes=2-5');
    expect(part.status).toBe(206);
    expect(part.headers.get('content-type')).toBe('video/webm');
    expect(part.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(part.headers.get('cross-origin-resource-policy')).toBe(
      'same-origin',
    );
    expect(await part.text()).toBe('2345');
    const tail = await ranged('bytes=7-');
    expect(tail.headers.get('content-range')).toBe('bytes 7-9/10');
    expect(await tail.text()).toBe('789');
    const past = await ranged('bytes=10-');
    expect(past.status).toBe(416);
    expect(past.headers.get('content-range')).toBe('bytes */10');
    expect((await ranged('bytes=0-1,4-5')).status).toBe(200);
    const outside = join(repo, 'secret.webm');
    writeFileSync(outside, 'webm');
    expect(
      (
        await handle(
          new Request(
            `http://127.0.0.1:3199/img?path=${encodeURIComponent(outside)}`,
            { headers: { range: 'bytes=0-1' } },
          ),
        )
      ).status,
    ).toBe(403);
  });

  test('answers only requests addressed to a loopback host', async () => {
    expect((await get('/api/rounds', 'evil.example:3199')).status).toBe(403);
    expect((await get('/api/rounds')).status).toBe(200);
  });

  test('appends a JSON answer and returns latest and all', async () => {
    const answer = { round: 'r1', question: 'q1', favourite: 'A' };
    expect((await post('/api/answers', answer)).status).toBe(200);
    expect(
      (await post('/api/answers', { ...answer, favourite: 'B' })).status,
    ).toBe(200);
    expect(
      (await post('/api/answers', { ...answer, favourite: 'C' }, 'text/plain'))
        .status,
    ).toBe(400);
    const res = (await (await get('/api/answers?round=r1')).json()) as {
      latest: Record<string, { favourite: string }>;
      all: unknown[];
    };
    expect(res.latest.q1?.favourite).toBe('B');
    expect(res.all).toHaveLength(2);
  });

  test('an invalid or malformed round id is not found', async () => {
    expect((await get('/api/rounds/..%2fanswers')).status).toBe(404);
    expect((await get('/api/rounds/%E0%A4%A')).status).toBe(404);
  });

  test('reports where rounds and images go', async () => {
    const res = await get('/api/config');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(await res.json()).toEqual({
      root: config.root,
      imageRoots: config.imageRoots,
      port: 3199,
    });
  });

  test('marks images and JSON same-origin only', async () => {
    const img = await get(`/img?path=${encodeURIComponent(image)}`);
    expect(img.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    const rounds = await get('/api/rounds');
    expect(rounds.headers.get('cross-origin-resource-policy')).toBe(
      'same-origin',
    );
  });

  test('refuses methods a route does not support', async () => {
    for (const method of ['PUT', 'OPTIONS', 'DELETE']) {
      const res = await handle(
        new Request('http://127.0.0.1:3199/api/rounds', { method }),
      );
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('GET');
    }
    expect(
      (
        await handle(
          new Request('http://127.0.0.1:3199/api/rounds', { method: 'POST' }),
        )
      ).status,
    ).toBe(405);
    expect((await get('/api/evolve/next')).status).toBe(405);
    expect((await post('/api/evolve', {})).status).toBe(404);
  });

  test('refuses a POST from another origin', async () => {
    const answer = { round: 'r2', question: 'q1', favourite: 'A' };
    expect(
      (await post('/api/answers', answer, undefined, 'https://evil.example'))
        .status,
    ).toBe(403);
    expect((await post('/api/answers', answer, undefined, 'null')).status).toBe(
      403,
    );
    expect(
      (await post('/api/answers', answer, undefined, 'http://127.0.0.1:3199'))
        .status,
    ).toBe(200);
    const res = (await (await get('/api/answers?round=r2')).json()) as {
      all: unknown[];
    };
    expect(res.all).toHaveLength(1);
  });

  test('a next generation is bred once, however often it is asked for', async () => {
    await writeRound(config, {
      id: 'evo',
      title: 'Evolve',
      questions: [
        {
          id: 'body',
          title: 'Body',
          type: 'evolve',
          pageUrl: 'http://127.0.0.1:3160/lab',
          base: { height: 1 },
          spec: { numeric: { height: { step: 0.2 } } },
          seed: 7,
        },
      ],
    });
    const round = (await (await get('/api/rounds/evo')).json()) as {
      questions: ReviewQuestion[];
    };
    const pick = round.questions[0]?.options?.[0]?.id ?? '';
    const ask = { round: 'evo', question: 'body', pick };
    // A double click: two requests at once.
    const [first, concurrent] = await Promise.all([
      post('/api/evolve/next', ask),
      post('/api/evolve/next', ask),
    ]);
    expect(first.status).toBe(200);
    const created = (await first.json()) as Next;
    expect(created.index).toBe(1);
    expect(created.question.id).toBe('body-g2');
    expect((await concurrent.json()) as Next).toEqual(created);
    const again = await post('/api/evolve/next', ask);
    expect((await again.json()) as Next).toEqual(created);
    const after = (await (await get('/api/rounds/evo')).json()) as {
      questions: ReviewQuestion[];
    };
    const ids = after.questions.map((q) => q.id);
    expect(ids).toEqual(['body', 'body-g2']);
    expect(
      (await post('/api/evolve/next', { ...ask, pick: 'nope' })).status,
    ).toBe(400);
  });
});

interface Next {
  question: ReviewQuestion;
  index: number;
}
