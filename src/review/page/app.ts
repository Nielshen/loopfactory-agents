/**
 * Entry of the review app page (bundled by serve.ts): routing and keys.
 */
import { background } from './dom.ts';
import { closeLightbox, isLightboxOpen, stepLightbox } from './lightbox.ts';
import { renderQuestion } from './question.ts';
import {
  go,
  optionsOf,
  route,
  setFavourite,
  state,
  toggleIn,
} from './state.ts';
import {
  fetchRound,
  renderHome,
  renderRounds,
  renderSummary,
} from './summary.ts';

async function render(): Promise<void> {
  const r = route();
  if (r.view === 'home') return renderHome();
  if (r.view === 'rounds') return renderRounds();
  if (r.view === 'summary') return renderSummary(r.round);
  let round = state.round;
  if (round?.id !== r.round) {
    const loaded = await fetchRound(r.round);
    round = loaded.round;
    state.round = round;
    state.latest = loaded.latest;
  }
  state.index = Math.min(r.index, round.questions.length);
  renderQuestion();
}

function onKey(event: KeyboardEvent): void {
  const target = event.target;
  if (
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLInputElement
  )
    return;
  // A focused clip seeks with ← →; only Escape still closes the lightbox.
  if (target instanceof HTMLVideoElement && event.key !== 'Escape') return;
  if (isLightboxOpen()) {
    if (event.key === 'Escape') closeLightbox();
    else if (event.key === 'ArrowLeft') stepLightbox(-1);
    else if (event.key === 'ArrowRight') stepLightbox(1);
    return;
  }
  const q = state.round?.questions[state.index];
  if (route().view !== 'question' || !q) return;
  const digit = /^Digit([1-6])$/.exec(event.code);
  if (digit && !event.metaKey && !event.ctrlKey) {
    const o = optionsOf(q)[Number(digit[1]) - 1];
    if (!o) return;
    event.preventDefault();
    if (event.shiftKey) toggleIn(q, 'alsoGood', o.id);
    else if (event.altKey) toggleIn(q, 'bad', o.id);
    else setFavourite(q, o.id);
    return;
  }
  if (event.key === 'ArrowRight' || event.key === 'Enter') go(state.index + 1);
  else if (event.key === 'ArrowLeft') go(state.index - 1);
}

document.addEventListener('keydown', onKey);
globalThis.addEventListener('hashchange', () => {
  background(render());
});
background(render());
