/**
 * The checks of a commit on Forgejo: its statuses, and those the target
 * branch's protection requires. Anything but a success stops a merge: a
 * status of another word, a required one that nobody posted, an answer that
 * cannot be read. The server refuses to merge without the required ones too;
 * this says so before, and is as strict where nothing is required.
 */
import { isRecord } from '../check/shared.ts';
import { HostError } from './code-host.ts';
import type { Checks } from './code-host.ts';
import { everyPage, ok, request } from './forgejo-api.ts';
import type { Server } from './forgejo-api.ts';

/** The statuses of `sha` in one word, those `base` requires included, and how many there are. */
export async function checksOf(
  server: Server,
  sha: string,
  base: string,
): Promise<{ checks: Checks; checkCount: number }> {
  const path = `repos/${server.repo}/commits/${sha}/status`;
  const entries = await everyPage(server, path, {
    entries: statusesIn,
    noHoles: true,
  });
  const statuses = entries.map(({ context, status }) => {
    if (typeof context !== 'string' || typeof status !== 'string')
      throw new HostError(`GET ${path}`, 'returned an invalid status');
    return { context, status };
  });
  const required = await requiredBy(server, base);
  const checkCount = statuses.length;
  const waiting =
    // No status at all is not a green one: the runner may not have started.
    checkCount === 0 ||
    statuses.some(({ status }) => status === 'pending') ||
    required.some(
      (pattern) => !statuses.some(({ context }) => pattern.test(context)),
    );
  const red = statuses.some(
    ({ status }) => status !== 'success' && status !== 'pending',
  );
  return {
    checks: red ? 'failure' : waiting ? 'pending' : 'success',
    checkCount,
  };
}

/** The entries of a combined status; a commit without any has `null` there. */
function statusesIn(body: unknown): unknown {
  if (!isRecord(body)) return undefined;
  return body.total_count === 0 ? [] : body.statuses;
}

/** The names of the statuses that the protection of `branch` requires, as patterns. */
async function requiredBy(server: Server, branch: string): Promise<RegExp[]> {
  const path = `repos/${server.repo}/branches/${encodeURIComponent(branch)}`;
  const { body } = ok(await request(server, 'GET', path));
  if (!isRecord(body) || typeof body.enable_status_check !== 'boolean')
    throw new HostError(`GET ${path}`, 'returned an invalid branch');
  if (!body.enable_status_check) return [];
  const names = body.status_check_contexts ?? [];
  if (!Array.isArray(names))
    throw new HostError(`GET ${path}`, 'returned invalid required checks');
  return names.map((name: unknown) => {
    // Forgejo's globs know more than `*` and `?`; one we cannot read is no pass.
    if (typeof name !== 'string' || /[[\]{}\\]/.test(name))
      throw new HostError(
        `GET ${path}`,
        `requires a check by a pattern that cannot be read (${String(name)})`,
      );
    const source = name
      .replaceAll(/[.+^$()|/]/g, String.raw`\$&`)
      .replaceAll('*', '.*')
      .replaceAll('?', '.');
    return new RegExp(`^${source}$`, 's');
  });
}
