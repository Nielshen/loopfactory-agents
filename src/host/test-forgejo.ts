/**
 * Test helper: the Forgejo servers a test runs against, the fake always and,
 * when `LOOPFACTORY_FORGEJO_TEST_URL` and `LOOPFACTORY_FORGEJO_TEST_TOKEN`
 * name one to try it on, a real one too: then the fake cannot drift. The token
 * needs `write:repository`, `write:user`, `write:organization` and
 * `write:issue`, and so does the one of a second user,
 * `LOOPFACTORY_FORGEJO_TEST_OTHER_TOKEN`; each run makes repos of its own and
 * deletes them.
 */
import { isRecord } from '../check/shared.ts';
import { fakeForgejo } from './fake-forgejo.ts';
import type { FakeForgejo } from './fake-forgejo.ts';

const TOKEN = 'fa'.repeat(20);
const OTHER_TOKEN = 'fb'.repeat(20);
/** What a runner asks of a server. */
const RUNNER = 'api/actions/runner.v1.RunnerService';

/** The servers by name, each started when its tests are described. */
export function forgejoServers(): [string, () => TestServer][] {
  const { LOOPFACTORY_FORGEJO_TEST_URL: url, ...rest } = process.env;
  const {
    LOOPFACTORY_FORGEJO_TEST_TOKEN: token,
    LOOPFACTORY_FORGEJO_TEST_OTHER_TOKEN: other,
  } = rest;
  const real: [string, () => TestServer][] =
    url === undefined || token === undefined || other === undefined
      ? []
      : [['a real server', () => served(url, token, other)]];
  return [
    [
      'the fake',
      () => {
        const fake = fakeForgejo(TOKEN, undefined, OTHER_TOKEN);
        const runJob = async (repo: string, end: JobEnd): Promise<void> => {
          fake.endRun(repo, end);
          return Promise.resolve();
        };
        return { ...served(fake.url, TOKEN, OTHER_TOKEN), fake, runJob };
      },
    ],
    ...real,
  ];
}

function served(url: string, token: string, other: string): TestServer {
  const api = apiAs(url, token);
  return {
    url,
    token,
    other,
    fake: undefined,
    api,
    apiOfOther: apiAs(url, other),
    runJob: async (repo, end) => runJob(url, api, repo, end),
  };
}

function apiAs(url: string, token: string): Api {
  return async (method, path, body) => {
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
  };
}

/** Takes the job of `repo` that waits longest as a runner would and says how it ended, without running it. */
async function runJob(
  url: string,
  api: Api,
  repo: string,
  end: JobEnd,
): Promise<void> {
  const say = async (
    call: string,
    body: unknown,
    login: Record<string, string> = {},
  ): Promise<Record<string, unknown>> => {
    const response = await fetch(`${url}/${RUNNER}/${call}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...login },
      body: JSON.stringify(body),
    });
    const parsed: unknown = await response.json();
    if (!response.ok || !isRecord(parsed))
      throw new Error(`${call}: ${response.status}`);
    return parsed;
  };
  const about = { version: 'v12.0.0', labels: ['none'] };
  const path = `repos/${repo}/actions/runners/registration-token`;
  const { token } = await api('GET', path);
  const { runner } = await say('Register', { ...about, name: 'test', token });
  if (!isRecord(runner)) throw new Error('no runner');
  const login = {
    'x-runner-uuid': String(runner.uuid),
    'x-runner-token': String(runner.token),
  };
  await say('Declare', about, login);
  const { task } = await say('FetchTask', { tasksVersion: 0 }, login);
  if (!isRecord(task)) throw new Error('no job waits');
  const now = new Date().toISOString();
  const times = { startedAt: now, stoppedAt: now };
  const result = `RESULT_${end.toUpperCase()}`;
  const state = { id: task.id, result, ...times };
  await say('UpdateTask', { state }, login);
}

export interface TestServer {
  readonly url: string;
  readonly token: string;
  /** The token of a user who is in no organisation. */
  readonly other: string;
  /** What only the fake can do; undefined for a real server. */
  readonly fake: FakeForgejo | undefined;
  /** A request that must succeed. */
  readonly api: Api;
  readonly apiOfOther: Api;
  /** Ends the job of `repo` that waits longest. */
  readonly runJob: (repo: string, end: JobEnd) => Promise<void>;
}

type JobEnd = 'success' | 'failure';

type Api = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<Record<string, unknown>>;
