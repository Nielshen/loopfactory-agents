/**
 * DOM and fetch helpers of the review app page. Text reaches the page only
 * as text nodes: manifests and comments are never parsed as HTML.
 */
/**
 * A clip of `video` (absolute path), muted and looping with controls; the
 * `poster` image (absolute path) shows until it plays.
 */
export function clip(
  video: string,
  poster: string | undefined,
  label: string,
): HTMLVideoElement {
  const node = el('video', {
    src: imgUrl(video),
    poster: poster === undefined ? undefined : imgUrl(poster),
    'aria-label': label,
    muted: true,
    loop: true,
    autoplay: true,
    playsinline: true,
    controls: true,
    preload: 'metadata',
  });
  // The attribute alone does not mute an element created by script, and
  // browsers autoplay only muted clips.
  node.muted = true;
  return node;
}

export function imgUrl(absolutePath: string): string {
  return `/img?path=${encodeURIComponent(absolutePath)}`;
}

/** A button that runs `onClick`. */
export function button(
  text: string,
  onClick: () => void,
  cls?: string,
): HTMLButtonElement {
  const node = el('button', { class: cls, text });
  node.addEventListener('click', onClick);
  return node;
}

/** An element with attributes (`class`, `text` or any attribute) and children. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | undefined> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    if (key === 'class') node.className = String(value);
    else if (key === 'text') node.textContent = String(value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue;
    node.append(
      typeof child === 'string' ? document.createTextNode(child) : child,
    );
  }
  return node;
}

type Child = Node | string | undefined | null | false;

export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${String(res.status)}`);
  return (await res.json()) as T;
}

export async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${url}: ${String(res.status)}`);
  return (await res.json()) as T;
}

/** Runs `task` without waiting; a failure shows as an alert, never silently. */
export function background(task: Promise<unknown>): void {
  task.catch((error: unknown) => {
    globalThis.alert(
      `Failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

/** The element with `id`; the page cannot work without it. */
function byId(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`#${id} missing from index.html`);
  return node;
}

export const app = byId('app');

export const lightbox = byId('lightbox');
