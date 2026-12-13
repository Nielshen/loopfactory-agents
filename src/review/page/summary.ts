/**
 * The rounds list and the per-round summary of the latest answers.
 */
import type {
  ReviewAnswer,
  ReviewQuestion,
  ReviewRound,
  RoundSummary,
} from '../types.ts';
import { app, el, getJson, imgUrl } from './dom.ts';
import { header, optionsOf, roundHash } from './state.ts';

/** `#/`: the first round (by order) at its next unanswered question. */
export async function renderHome(): Promise<void> {
  const rounds = await getJson<RoundSummary[]>('/api/rounds');
  const first = rounds[0];
  if (!first) {
    await renderRounds();
    return;
  }
  location.replace(roundHash(first.id, resumeAt(first)));
}

export async function renderRounds(): Promise<void> {
  const rounds = await getJson<RoundSummary[]>('/api/rounds');
  app.replaceChildren(
    header('Rounds'),
    el(
      'main',
      {},
      rounds.length === 0
        ? el('div', {
            class: 'empty-state',
            text: 'No rounds yet. Put a JSON manifest under <root>/rounds/ (look-review skill).',
          })
        : el('div', { class: 'rounds' }, ...rounds.map(roundCard)),
    ),
  );
}

function roundCard(r: RoundSummary): HTMLElement {
  const label =
    r.answered === 0
      ? 'Start'
      : r.answered >= r.questions
        ? 'View'
        : 'Continue';
  return el(
    'div',
    { class: 'round-card' },
    el('h3', { text: r.title }),
    el('div', {
      class: 'meta',
      text: `${r.id} · ${String(r.answered)} of ${String(r.questions)} questions answered`,
    }),
    el(
      'a',
      { href: roundHash(r.id, resumeAt(r)) },
      el('button', { class: 'primary', text: label }),
    ),
    ' ',
    el(
      'a',
      { href: `#/summary/${encodeURIComponent(r.id)}` },
      el('button', { class: 'ghost', text: 'Summary' }),
    ),
  );
}

function resumeAt(r: RoundSummary): number {
  return Math.max(1, Math.min(r.answered + 1, r.questions));
}

export async function renderSummary(roundId?: string): Promise<void> {
  const ids = roundId
    ? [roundId]
    : (await getJson<RoundSummary[]>('/api/rounds')).map((r) => r.id);
  const sections = await Promise.all(ids.map(section));
  app.replaceChildren(
    header('Summary', roundId),
    el(
      'main',
      {},
      ...(sections.length > 0
        ? sections
        : [el('div', { class: 'empty-state', text: 'No answers yet.' })]),
    ),
  );
}

async function section(id: string): Promise<HTMLElement> {
  const { round, latest } = await fetchRound(id);
  const heads = [
    'Question',
    'Favourite',
    'Also good',
    'Bad',
    'Comment',
    'Time',
  ];
  return el(
    'section',
    {},
    el('h2', { text: round.title }),
    el(
      'p',
      { class: 'q-context' },
      `${id} · `,
      el('a', {
        href: `/api/answers?round=${encodeURIComponent(id)}`,
        target: '_blank',
        text: 'raw answers (JSON)',
      }),
    ),
    el(
      'table',
      {},
      el('thead', {}, el('tr', {}, ...heads.map((text) => el('th', { text })))),
      el(
        'tbody',
        {},
        ...round.questions.map((q, i) => row(round, q, i, latest[q.id])),
      ),
    ),
  );
}

export async function fetchRound(
  id: string,
): Promise<{ round: ReviewRound; latest: Record<string, ReviewAnswer> }> {
  const round = await getJson<ReviewRound>(
    `/api/rounds/${encodeURIComponent(id)}`,
  );
  const { latest } = await getJson<AnswersResponse>(
    `/api/answers?round=${encodeURIComponent(id)}`,
  );
  return { round, latest };
}

interface AnswersResponse {
  latest: Record<string, ReviewAnswer>;
}

function row(
  round: ReviewRound,
  q: ReviewQuestion,
  i: number,
  a: ReviewAnswer | undefined,
): HTMLElement {
  const favourite = a?.favourite
    ? pill(q, a.favourite, 'fav')
    : a?.skipped
      ? el('span', { class: 'pill skip', text: 'skipped' })
      : el('span', { class: 'count', text: '–' });
  return el(
    'tr',
    {},
    el(
      'td',
      {},
      el('a', {
        href: roundHash(round.id, i + 1),
        text: `${String(i + 1)}. ${q.title}`,
      }),
    ),
    el('td', {}, favourite),
    el('td', {}, ...(a?.alsoGood ?? []).map((x) => pill(q, x, 'good'))),
    el('td', {}, ...(a?.bad ?? []).map((x) => pill(q, x, 'bad'))),
    el('td', { text: a?.comment ?? '' }),
    el('td', {
      class: 'count',
      text: a?.timestamp ? new Date(a.timestamp).toLocaleString() : '',
    }),
  );
}

function pill(q: ReviewQuestion, id: string, kind: string): HTMLElement {
  const o = optionsOf(q).find((x) => x.id === id);
  return el(
    'span',
    { class: `pill ${kind}` },
    o?.image
      ? el('img', { src: imgUrl(o.image), alt: '' })
      : o?.video
        ? el('video', {
            src: imgUrl(o.video),
            muted: true,
            preload: 'metadata',
          })
        : null,
    o?.label ?? id,
  );
}
