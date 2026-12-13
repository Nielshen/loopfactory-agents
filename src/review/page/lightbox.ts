/**
 * The lightbox: one option (or context image) large; a click on an image
 * toggles 1:1 pixels centred on the click point, a clip plays large with its
 * controls, ← → step through the options.
 */
import type { ReviewQuestion } from '../types.ts';
import { button, clip, el, imgUrl, lightbox } from './dom.ts';
import { optionsOf, setFavourite, state } from './state.ts';

let current: ReviewQuestion | undefined;
/** Option index, or -1 - i for context image i. */
let index = 0;

export function isLightboxOpen(): boolean {
  return lightbox.classList.contains('open');
}

export function openLightbox(q: ReviewQuestion, at: number): void {
  current = q;
  index = at;
  draw();
  lightbox.classList.add('open');
  lightbox.setAttribute('aria-hidden', 'false');
}

export function stepLightbox(delta: number): void {
  if (!current || index < 0) return;
  const n = optionsOf(current).length;
  if (n === 0) return;
  index = (index + delta + n) % n;
  draw();
}

function draw(): void {
  const q = current;
  if (!q) return;
  const isContext = index < 0;
  const option = isContext ? undefined : optionsOf(q)[index];
  const title = isContext
    ? `Context image ${String(-index)}`
    : `${String(index + 1)} · ${option?.label ?? ''}`;
  const stage = el('div', { class: 'stage' });
  let zoom = false;
  const src = isContext ? q.contextImages?.[-index - 1] : option?.image;
  if (option?.url && state.reach.get(option.url) === true) {
    stage.append(el('iframe', { src: option.url, title: option.label }));
  } else if (option?.video) {
    stage.append(clip(option.video, option.image, title));
    stage.classList.add('playing');
  } else if (src) {
    const img = el('img', { src: imgUrl(src), alt: title });
    stage.append(img);
    zoomable(stage, img);
    zoom = true;
  }
  const favourite = option
    ? button('★ Favourite', () => {
        setFavourite(q, option.id);
        closeLightbox();
      })
    : null;
  lightbox.replaceChildren(
    el(
      'div',
      { class: 'bar' },
      button(
        '←',
        () => {
          stepLightbox(-1);
        },
        'ghost',
      ),
      button(
        '→',
        () => {
          stepLightbox(1);
        },
        'ghost',
      ),
      el('span', { class: 'title', text: title }),
      el('span', { text: option?.description ?? '' }),
      el('span', { class: 'spacer' }),
      zoom ? el('span', { text: 'Click: 1:1 / fit' }) : null,
      favourite,
      button('Close (Esc)', closeLightbox),
    ),
    stage,
  );
}

export function closeLightbox(): void {
  lightbox.classList.remove('open');
  lightbox.setAttribute('aria-hidden', 'true');
  lightbox.replaceChildren();
  current = undefined;
}

function zoomable(stage: HTMLElement, img: HTMLImageElement): void {
  stage.addEventListener('click', (event) => {
    if (!stage.classList.toggle('zoomed')) return;
    const rect = stage.getBoundingClientRect();
    const fx = (event.clientX - rect.left) / rect.width;
    const fy = (event.clientY - rect.top) / rect.height;
    requestAnimationFrame(() => {
      stage.scrollLeft = fx * img.naturalWidth - rect.width / 2;
      stage.scrollTop = fy * img.naturalHeight - rect.height / 2;
    });
  });
}
