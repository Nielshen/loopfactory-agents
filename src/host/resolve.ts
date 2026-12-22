/**
 * Which server holds the pull requests of a checkout (docs/specs/forgejo.md):
 * in CI the one whose runner started the job, else the one `origin` names.
 * No server is asked. `github.com` is GitHub; another host is Forgejo only
 * when `FORGEJO_URL` names the same one, or GitHub when `GH_HOST` does, and
 * otherwise the call stops, so `gh` never answers from another remote.
 */
import { exec } from '../check/shared.ts';
import { ciHost } from './ci.ts';
import { HostError } from './code-host.ts';
import type { DescriptionHost, ForgejoHost, Host } from './code-host.ts';
import { forgejoHost } from './forgejo.ts';
import { githubHost } from './github.ts';

const GITHUB = new Set(['github.com', 'www.github.com', 'ssh.github.com']);
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);
/** `[user@]host:path`, git's short form of an SSH address. */
const SCP = /^(?:[^/@]+@)?([^/:]+):(?!\/\/)(.+)$/;

/** The host of `where`, looked for at the first call: a verb that asks nothing needs none. */
export function codeHost(where: Where): DescriptionHost {
  let found: Promise<Host> | undefined;
  const host = async (): Promise<Host> => {
    found ??= resolveHost(where);
    return found;
  };
  return {
    pullRequest: async (ref, fields, only) =>
      (await host()).pullRequest(ref, fields, only),
    currentTitle: async () => (await host()).currentTitle(),
    pullRequestsOnto: async (branch, fields) =>
      (await host()).pullRequestsOnto(branch, fields),
    pullRequestsForCommit: async (sha) =>
      (await host()).pullRequestsForCommit(sha),
    editPullRequest: async (number, change) =>
      (await host()).editPullRequest(number, change),
    discussion: async (pr) => (await host()).discussion(pr),
  };
}

/** The host of `where`; throws `HostError` when it is not clear. */
export async function resolveHost(where: Where): Promise<Host> {
  const { cwd, env } = where;
  const ci = ciHost(env);
  if (ci === 'github') return githubHost(where);
  const origin = await originOf(cwd, env);
  if (ci === 'forgejo') {
    const api = env.FORGEJO_API_URL ?? '';
    const repo = where.repo ?? env.FORGEJO_REPOSITORY ?? origin?.repo;
    return forgejoAt(where, { origin, api, name: 'FORGEJO_API_URL', repo });
  }
  // A path or no remote at all: `gh` says itself what it misses.
  if (origin === undefined || isGithub(origin, env)) return githubHost(where);
  const url = env.FORGEJO_URL;
  if (url === undefined || url === '')
    throw new HostError(
      'the server of origin',
      `${origin.host} is not github.com; set FORGEJO_URL to its address if it runs Forgejo (GH_HOST for a GitHub server)`,
    );
  const { hostname, protocol } = parsed(url, 'FORGEJO_URL');
  if (protocol !== 'https:' && !LOOPBACK.has(hostname))
    throw new HostError(
      'FORGEJO_URL',
      'not an https address: the token would travel in the clear',
    );
  return forgejoAt(where, {
    origin,
    api: `${url.replace(/\/+$/, '')}/api/v1`,
    name: 'FORGEJO_URL',
    repo: where.repo ?? origin.repo,
  });
}

/** Forgejo at `api`, if that is the server of `origin`: the token goes nowhere else. */
function forgejoAt(
  { cwd, env, warn, sleep, trustedAccounts }: Where,
  at: {
    origin: Origin | undefined;
    api: string;
    /** The variable the address comes from. */
    name: string;
    repo: string | undefined;
  },
): ForgejoHost {
  const { origin, api, name, repo } = at;
  const server = parsed(api, name);
  const host = origin?.web === true ? server.host : server.hostname;
  if (origin?.host !== host)
    throw new HostError(
      name,
      `it names ${host}, but origin is on ${origin?.host ?? 'no server'}`,
    );
  if (repo === undefined || !/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw new HostError('the server of origin', 'origin names no owner/repo');
  return forgejoHost({
    cwd,
    env,
    api,
    repo,
    warn,
    trustedAccounts,
    sleep,
  });
}

function parsed(url: string, name: string): URL {
  const address = URL.canParse(url) ? new URL(url) : undefined;
  if (address === undefined || !/^https?:$/.test(address.protocol))
    throw new HostError(name, 'not an http address');
  if (address.username !== '' || address.password !== '')
    throw new HostError(name, 'it holds a login; the token is FORGEJO_TOKEN');
  return address;
}

function isGithub(origin: Origin, env: Env): boolean {
  const { host } = origin;
  return (
    GITHUB.has(host) ||
    host.endsWith('.ghe.com') ||
    host === env.GH_HOST?.toLowerCase()
  );
}

/** The server and repo of the remote `origin`; undefined for none and for a local path. */
async function originOf(cwd: string, env: Env): Promise<Origin | undefined> {
  const remote = await exec(['git', 'remote', 'get-url', 'origin'], {
    cwd,
    env,
  });
  const url = remote.code === 0 ? remote.stdout.trim() : '';
  const address = URL.canParse(url) ? new URL(url) : undefined;
  if (address !== undefined && /^https?:$/.test(address.protocol))
    return {
      host: address.host,
      web: true,
      repo: ownerAndName(address.pathname),
    };
  // `ssh:`, `git+ssh:`, `git:` and the like name a host too; `file:` has none.
  const named = address !== undefined && address.hostname !== '';
  const scp = named ? undefined : SCP.exec(url);
  const name = named ? address.hostname : scp?.[1];
  if (name === undefined || address?.protocol === 'file:') return undefined;
  // The name may be an alias of the user's SSH configuration.
  const ssh = !named || address.protocol.includes('ssh');
  const config = ssh
    ? await exec(['ssh', '-G', '--', name], { cwd, env })
    : undefined;
  const real = /^hostname (\S+)$/m.exec(config?.stdout ?? '')?.[1] ?? name;
  return {
    host: real.toLowerCase(),
    web: false,
    repo: ownerAndName(named ? address.pathname : (scp?.[2] ?? '')),
  };
}

/** The last two parts of a path, without `.git`; a server may live under a path of its host. */
function ownerAndName(path: string): string | undefined {
  const parts = path
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split('/')
    .filter((part) => part !== '');
  return parts.length < 2 ? undefined : parts.slice(-2).join('/');
}

interface Where {
  readonly cwd: string;
  readonly env: Env;
  /** `owner/name`, instead of the repo of `origin`. */
  readonly repo?: string | undefined;
  /** Hears what a caller should know of the choice of a PR. */
  readonly warn?: ((line: string) => void) | undefined;
  /** `trustedAccounts` of `harness.config.ts`, for a caller that judges checks or trust. */
  readonly trustedAccounts?: readonly number[] | undefined;
  /** Waits between two looks at a server; replaced in tests. */
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
}

type Env = Readonly<Record<string, string | undefined>>;

interface Origin {
  /** With its port on http, which is the web's; the port of another address is not. */
  readonly host: string;
  /** An http address. */
  readonly web: boolean;
  readonly repo: string | undefined;
}
