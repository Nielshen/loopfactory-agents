/**
 * Test helper: the Forgejo servers a test runs against, the fake always and,
 * when `LOOPFACTORY_FORGEJO_TEST_URL` and `LOOPFACTORY_FORGEJO_TEST_TOKEN`
 * name one to try it on, a real one too: then the fake cannot drift. The token
 * needs `write:repository`, `write:user` and `write:organization`; each run
 * makes repos of its own and deletes them.
 */
import { isRecord } from '../check/shared.ts';
import { fakeForgejo } from './fake-forgejo.ts';
import type { FakeForgejo } from './fake-forgejo.ts';

const TOKEN = 'fa'.repeat(20);

/** The servers by name, each started when its tests are described. */
export function forgejoServers(): [string, () => TestServer][] {
  const { LOOPFACTORY_FORGEJO_TEST_URL: url, ...rest } = process.env;
  const { LOOPFACTORY_FORGEJO_TEST_TOKEN: token } = rest;
  const real: [string, () => TestServer][] =
    url === undefined || token === undefined
      ? []
      : [['a real server', () => served(url, token)]];
  return [
    [
      'the fake',
      () => {
        const fake = fakeForgejo(TOKEN);
        return { ...served(fake.url, TOKEN), fake };
      },
    ],
    ...real,
  ];
}

function served(url: string, token: string): TestServer {
  return {
    url,
    token,
    fake: undefined,
    api: async (method, path, body) => {
      const response = await fetch(`${url}/api/v1/${path}`, {
        method,
        headers: {
          authorization: `token ${token}`,
          'content-type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      if (!response.ok)
        throw new Error(`${method} ${path}: ${response.status} ${text}`);
      const parsed: unknown = text === '' ? {} : JSON.parse(text);
      return isRecord(parsed) ? parsed : {};
    },
  };
}

export interface TestServer {
  readonly url: string;
  readonly token: string;
  /** What only the fake can do; undefined for a real server. */
  readonly fake: FakeForgejo | undefined;
  /** A request that must succeed. */
  readonly api: (
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<Record<string, unknown>>;
}
