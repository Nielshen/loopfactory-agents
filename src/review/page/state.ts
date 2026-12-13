/**
 * The page's state, hash routes and the verdict actions that save answers.
 * Hash routes: #/ (first open round), #/rounds, #/r/<round>/<n> (question n,
 * 1-based), #/summary/<round>.
 */
import { isAnswered } from '../answers.ts';
import type {
  ReviewAnswer,
  ReviewOption,
  ReviewQuestion,
  ReviewRound,
} from '../types.ts';
import { app, background, el, postJson } from './dom.ts';

export const state: State = { latest: {}, index: 0, reach: new Map() };

interface State {
  round?: ReviewRound;
  latest: Record<string, ReviewAnswer>;
  index: number;
  /** Whether a live option URL answered (`/api/reach`), by URL. */
  reach: Map<string, boolean>;
}

/** The last save's outcome; the header shows it, also after a re-render. */
const saveStatus = { text: '', failed: false };

/** Opens question `index` (0-based) of the current round; past the end is "done". */
export function go(index: number): void {
  const round = state.round;
  if (!round) return;
  const n = Math.max(0, Math.min(index, round.questions.length));
  location.hash = roundHash(round.id, n + 1);
}

export function header(title: string, round?: string): HTMLElement {
  const { view } = route();
  const link = (href: string, active: boolean, text: string): HTMLElement =>
    el('a', { href, class: active ? 'active' : undefined, text });
  return el(
    'header',
    {},
    el('h1', { text: 'Review' }),
    el('span', { class: 'count', text: title }),
    el('span', { class: 'spacer' }),
    el('span', {
      class: saveStatus.failed ? 'saved error' : 'saved',
      text: saveStatus.text,
    }),
    el(
      'nav',
      {},
      link('#/rounds', view === 'rounds', 'Rounds'),
      round
        ? link(roundHash(round, 1), view === 'question', 'Questions')
        : null,
      link(
        round ? `#/summary/${encodeURIComponent(round)}` : '#/summary',
        view === 'summary',
        'Summary',
      ),
    ),
  );
}

export function route(): Route {
  const [head, a, b] = location.hash.replace(/^#\/?/, '').split('/');
  if (head === 'r' && a)
    return {
      view: 'question',
      round: decodeURIComponent(a),
      index: Math.max(0, (Number.parseInt(b ?? '1', 10) || 1) - 1),
    };
  if (head === 'summary')
    return a
      ? { view: 'summary', round: decodeURIComponent(a) }
      : { view: 'summary' };
  if (head === 'rounds') return { view: 'rounds' };
  return { view: 'home' };
}

export type Route =
  | { view: 'home' }
  | { view: 'rounds' }
  | { view: 'question'; round: string; index: number }
  | { view: 'summary'; round?: string };

export function roundHash(round: string, n: number): string {
  return `#/r/${encodeURIComponent(round)}/${String(n)}`;
}

export function optionsOf(q: ReviewQuestion): ReviewOption[] {
  return q.options ?? [];
}

/** The save chain per round and question, and how many saves it still holds. */
const queues = new Map<string, { tail: Promise<void>; pending: number }>();

export function setFavourite(q: ReviewQuestion, id: string): void {
  const a = answerOf(q);
  background(
    save(q, {
      favourite: a.favourite === id ? null : id,
      alsoGood: a.alsoGood.filter((x) => x !== id),
      bad: a.bad.filter((x) => x !== id),
      skipped: false,
    }),
  );
}

export function toggleIn(
  q: ReviewQuestion,
  field: 'alsoGood' | 'bad',
  id: string,
): void {
  const a = answerOf(q);
  const other = field === 'alsoGood' ? 'bad' : 'alsoGood';
  const list = a[field].includes(id)
    ? a[field].filter((x) => x !== id)
    : [...a[field], id];
  background(
    save(q, {
      [field]: list,
      [other]: a[other].filter((x) => x !== id),
      favourite: a.favourite === id ? null : a.favourite,
      skipped: false,
    }),
  );
}

/**
 * Saves the answer with `patch`; every change appends a line. Saves of one
 * question run one after another, so the server gets them in order. Never
 * rejects: resolves to whether it was saved; a failure shows in the `.saved`
 * indicator.
 */
export function save(
  q: ReviewQuestion,
  patch: Partial<ReviewAnswer>,
): Promise<boolean> {
  const next: ReviewAnswer = { ...answerOf(q), ...patch };
  state.latest[q.id] = next;
  renderVerdicts(q);
  const key = `${next.round}/${q.id}`;
  const queue = queues.get(key) ?? { tail: Promise.resolve(), pending: 0 };
  queue.pending += 1;
  const done = queue.tail
    .then(() => post(q, next))
    .finally(() => {
      queue.pending -= 1;
      if (queue.pending === 0) queues.delete(key);
    });
  queue.tail = done.then(() => undefined);
  queues.set(key, queue);
  return done;
}

/** Marks each option card and its buttons with the current answer. */
export function renderVerdicts(q: ReviewQuestion): void {
  const a = answerOf(q);
  for (const card of app.querySelectorAll<HTMLElement>('.option')) {
    const id = card.dataset.option ?? '';
    const on = {
      fav: a.favourite === id,
      good: a.alsoGood.includes(id),
      bad: a.bad.includes(id),
    };
    card.classList.toggle('fav', on.fav);
    card.classList.toggle('good', on.good);
    card.classList.toggle('bad', on.bad);
    for (const button of card.querySelectorAll<HTMLButtonElement>(
      '[data-verdict]',
    )) {
      const verdict = button.dataset.verdict;
      button.classList.toggle('on-fav', verdict === 'fav' && on.fav);
      button.classList.toggle('on-good', verdict === 'good' && on.good);
      button.classList.toggle('on-bad', verdict === 'bad' && on.bad);
    }
  }
}

export function answerOf(q: ReviewQuestion): ReviewAnswer {
  return (
    state.latest[q.id] ?? {
      round: state.round?.id ?? '',
      question: q.id,
      favourite: null,
      alsoGood: [],
      bad: [],
      comment: '',
      skipped: false,
      timestamp: '',
    }
  );
}

async function post(q: ReviewQuestion, next: ReviewAnswer): Promise<boolean> {
  try {
    const saved = await postJson<ReviewAnswer>('/api/answers', next);
    const queue = queues.get(`${next.round}/${q.id}`);
    // Only the last queued save may replace the local answer: an earlier
    // response would undo a change made while it was on its way.
    if (queue?.pending === 1 && state.round?.id === saved.round)
      state.latest[q.id] = saved;
    showSaved(`saved ${new Date(saved.timestamp).toLocaleTimeString()}`, false);
    renderProgress();
    return true;
  } catch (error) {
    showSaved(`not saved: ${String(error)}`, true);
    return false;
  }
}

export function renderProgress(): void {
  const round = state.round;
  if (!round) return;
  const total = round.questions.length;
  const answered = round.questions.filter((q) =>
    isAnswered(state.latest[q.id]),
  ).length;
  const bar = document.querySelector<HTMLElement>('.progress > div');
  if (bar)
    bar.style.width = `${String(Math.round((answered / Math.max(1, total)) * 100))}%`;
  const count = document.querySelector<HTMLElement>('.q-head .count');
  if (count)
    count.textContent = `Question ${String(Math.min(state.index + 1, total))} of ${String(total)} · ${String(answered)} answered`;
}

function showSaved(text: string, failed: boolean): void {
  saveStatus.text = text;
  saveStatus.failed = failed;
  const tag = document.querySelector<HTMLElement>('.saved');
  if (!tag) return;
  tag.textContent = text;
  tag.classList.toggle('error', failed);
}
