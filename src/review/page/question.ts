/**
 * One question per screen: 2–6 option cards with verdict buttons, the
 * context, a comment (saved after a pause in typing) and the navigation.
 */
import type { ReviewOption, ReviewQuestion, ReviewRound } from '../types.ts';
import {
  app,
  background,
  button,
  clip,
  el,
  getJson,
  imgUrl,
  postJson,
} from './dom.ts';
import { openLightbox } from './lightbox.ts';
import {
  answerOf,
  go,
  header,
  optionsOf,
  renderProgress,
  renderVerdicts,
  save,
  setFavourite,
  state,
  toggleIn,
} from './state.ts';

const COMMENT_DELAY_MS = 500;
const HINT =
  'Keys: 1–6 favourite · Shift+1–6 also good · Alt+1–6 bad · ← → previous/next · Esc closes the enlarged view · click an image to enlarge; clips play muted, Enlarge plays one large, ← → seek a clip you clicked.';

let commentTimer: ReturnType<typeof setTimeout> | undefined;

/** Asks the server once per live URL; re-renders when one answers. */
function checkReach(q: ReviewQuestion): void {
  for (const o of optionsOf(q)) {
    const url = o.url;
    if (url === undefined || state.reach.has(url)) continue;
    state.reach.set(url, false);
    background(
      getJson<{ ok: boolean }>(
        `/api/reach?url=${encodeURIComponent(url)}`,
      ).then(({ ok }) => {
        state.reach.set(url, ok);
        if (ok && state.round?.questions[state.index] === q) renderQuestion();
      }),
    );
  }
}

export function renderQuestion(): void {
  const round = state.round;
  if (!round) return;
  const q = round.questions[state.index];
  if (!q) {
    renderDone(round);
    return;
  }
  const options = optionsOf(q);
  // One option (an acceptance clip) fills the width.
  const cols =
    options.length === 1
      ? 1
      : options.length === 2 || options.length === 4
        ? 2
        : 3;
  const grid = el(
    'div',
    { class: 'options' },
    ...options.map((o, i) => card(o, i, q)),
  );
  grid.style.setProperty('--cols', String(cols));
  app.replaceChildren(
    header(round.title, round.id),
    el('div', { class: 'progress' }, el('div')),
    el(
      'main',
      {},
      el(
        'div',
        { class: 'q-head' },
        el('h2', { text: q.title }),
        el('span', { class: 'count' }),
      ),
      q.context ? el('p', { class: 'q-context', text: q.context }) : null,
      contextImages(q),
      grid,
      el('div', { class: 'foot' }, commentBox(q), navigation(round, q)),
      el('div', { class: 'hint', text: HINT }),
    ),
  );
  renderVerdicts(q);
  renderProgress();
  checkReach(q);
}

function card(o: ReviewOption, i: number, q: ReviewQuestion): HTMLElement {
  const verdict = el(
    'div',
    { class: 'verdict' },
    verdictButton('★ Favourite', 'fav', () => {
      setFavourite(q, o.id);
    }),
    verdictButton('Also good', 'good', () => {
      toggleIn(q, 'alsoGood', o.id);
    }),
    verdictButton('Bad', 'bad', () => {
      toggleIn(q, 'bad', o.id);
    }),
  );
  if (o.image || o.video || (o.url && state.reach.get(o.url) === true))
    verdict.append(
      button(
        'Enlarge',
        () => {
          openLightbox(q, i);
        },
        'ghost',
      ),
    );
  return el(
    'div',
    { class: 'option', 'data-option': o.id },
    el('span', { class: 'key', text: String(i + 1) }),
    media(o, q),
    el('div', { class: 'label', text: o.label }),
    o.description ? el('div', { class: 'desc', text: o.description }) : null,
    verdict,
  );
}

function media(o: ReviewOption, q: ReviewQuestion): HTMLElement {
  const box = el('div', { class: 'media' });
  if (o.url && state.reach.get(o.url) === true) {
    box.append(el('iframe', { src: o.url, loading: 'lazy', title: o.label }));
    box.style.cursor = 'default';
  } else if (o.video) {
    // Its controls take the clicks; Enlarge opens the lightbox.
    const video = clip(o.video, o.image, o.label);
    video.addEventListener('loadedmetadata', () => {
      if (video.videoHeight > video.videoWidth * 0.7) box.classList.add('tall');
    });
    box.append(video);
    box.style.cursor = 'default';
  } else if (o.image) {
    const img = el('img', {
      src: imgUrl(o.image),
      alt: o.label,
      loading: 'lazy',
    });
    img.addEventListener('load', () => {
      if (img.naturalHeight > img.naturalWidth * 0.7) box.classList.add('tall');
    });
    box.append(img);
    box.addEventListener('click', () => {
      openLightbox(q, optionsOf(q).indexOf(o));
    });
  } else if (o.url) {
    box.append(
      el('div', { class: 'empty', text: `Page not reachable: ${o.url}` }),
    );
    if (o.recipe !== undefined)
      box.append(
        el('pre', {
          class: 'empty',
          text: JSON.stringify(o.recipe, null, 1).slice(0, 600),
        }),
      );
  } else {
    box.append(el('div', { class: 'empty', text: 'no image' }));
  }
  return box;
}

function verdictButton(
  text: string,
  verdict: string,
  onClick: () => void,
): HTMLButtonElement {
  const node = button(text, onClick);
  node.dataset.verdict = verdict;
  return node;
}

function contextImages(q: ReviewQuestion): HTMLElement | null {
  if (!q.contextImages?.length) return null;
  return el(
    'div',
    { class: 'ctx-images' },
    ...q.contextImages.map((file, i) => {
      const img = el('img', {
        src: imgUrl(file),
        alt: `Context image ${String(i + 1)}`,
        title: 'Context image (click to enlarge)',
      });
      img.addEventListener('click', () => {
        openLightbox(q, -1 - i);
      });
      return img;
    }),
  );
}

function commentBox(q: ReviewQuestion): HTMLTextAreaElement {
  const comment = el('textarea', {
    placeholder:
      'Comment (optional): what works, what bothers you, what is missing …',
  });
  comment.value = answerOf(q).comment;
  comment.addEventListener('input', () => {
    clearTimeout(commentTimer);
    commentTimer = setTimeout(() => {
      background(save(q, { comment: comment.value }));
    }, COMMENT_DELAY_MS);
  });
  return comment;
}

function navigation(round: ReviewRound, q: ReviewQuestion): HTMLElement {
  return el(
    'div',
    { class: 'nav' },
    button(
      '← Back',
      () => {
        go(state.index - 1);
      },
      'ghost',
    ),
    button('Skip', () => {
      background(
        save(q, { skipped: true, favourite: null }).then((saved) => {
          if (saved) go(state.index + 1);
        }),
      );
    }),
    button(
      'Reset',
      () => {
        background(
          save(q, {
            favourite: null,
            alsoGood: [],
            bad: [],
            skipped: false,
          }),
        );
      },
      'ghost',
    ),
    q.type === 'evolve'
      ? button('Next generation from the favourite', () => {
          background(nextGeneration(round, q));
        })
      : null,
    button(
      'Next →',
      () => {
        go(state.index + 1);
      },
      'primary',
    ),
  );
}

async function nextGeneration(
  round: ReviewRound,
  q: ReviewQuestion,
): Promise<void> {
  const favourite = answerOf(q).favourite;
  if (favourite === null) {
    globalThis.alert('Pick a favourite first.');
    return;
  }
  let res: { question: ReviewQuestion; index: number };
  try {
    res = await postJson('/api/evolve/next', {
      round: round.id,
      question: q.id,
      pick: favourite,
    });
  } catch (error) {
    globalThis.alert(`Next generation failed: ${String(error)}`);
    return;
  }
  // The server returns an existing next generation instead of a second one.
  if (!round.questions.some((other) => other.id === res.question.id))
    round.questions.splice(res.index, 0, res.question);
  go(round.questions.findIndex((other) => other.id === res.question.id));
}

function renderDone(round: ReviewRound): void {
  app.replaceChildren(
    header(round.title, round.id),
    el('div', { class: 'progress' }, el('div')),
    el(
      'main',
      {},
      el(
        'div',
        { class: 'done' },
        el('h2', { text: 'Round done. Thank you!' }),
        el('p', {
          text: 'Every answer is saved. You can open and change any question again.',
        }),
        el(
          'a',
          { href: `#/summary/${encodeURIComponent(round.id)}` },
          el('button', { class: 'primary', text: 'View the summary' }),
        ),
        ' ',
        button(
          'Back to the last question',
          () => {
            go(round.questions.length - 1);
          },
          'ghost',
        ),
      ),
    ),
  );
  renderProgress();
}
