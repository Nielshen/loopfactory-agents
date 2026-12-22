/**
 * Matches a repo's own patterns for the secret guard on a thread of its own:
 * a pattern can keep the engine busy without end, and only another thread
 * can still answer then.
 */
import { decide } from './secret-guard.ts';

globalThis.addEventListener('message', (message: MessageEvent<Request>) => {
  postMessage(decide(message.data.event, message.data.extra));
});

interface Request {
  readonly event: unknown;
  readonly extra: readonly string[];
}
