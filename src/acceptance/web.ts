import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
/**
 * The `web` acceptance adapter: a web app in headless Chromium through
 * Playwright. `playwright-core` is an optional peer of this package, so only
 * a repo with web suites installs it, at the version the harness pins; its
 * browsers come from `bunx playwright-core install chromium`. A project entry:
 *
 *   { adapter: 'web',
 *     url: 'http://127.0.0.1:{port}/',          // the page each suite opens
 *     start: ['bun', 'run', 'dev', '--port', '{port}'],  // optional dev server
 *     ready: '#app[data-ready]',                // optional selector the page shows when ready
 *     readyMs: 60_000, viewport: { width: 1280, height: 720 }, channel: 'chrome' }
 *
 * With `start`, the first test that calls `t.app()` starts the server on a
 * free port (`{port}` and `PORT`), in its own process group, logging to
 * `<outDir>/web-server.log`, and waits until the URL answers. Each suite
 * gets a fresh browser context (own storage), closed at the suite's end.
 * Recording films the suite into `<outDir>/<slug>.webm` with the page's
 * actions shown and a chapter card per test.
 */
import type { Subprocess } from 'bun';
import type {
  Browser,
  BrowserContext,
  BrowserType,
  Page,
} from 'playwright-core';
import { isRecord, withoutToken } from '../check/shared.ts';
import { harnessFacts } from '../harness-facts.ts';
import type { Adapter, AdapterFactory, TestRef } from './adapter.ts';
import { SetupFailure } from './suite.ts';
import type { WebApp } from './suite.ts';

const DEFAULT_READY_MS = 60_000;
const DEFAULT_VIEWPORT = { width: 1280, height: 720 };
const POLL_MS = 250;
const SEES_MS = 5000;
const ERRORS_KEPT = 10;
const LOG_TAIL = 2000;
const STOP_WAIT_MS = 5000;

export const webAdapter: AdapterFactory = (settings, run) => {
  const web = parseWebSettings(settings);
  let server: Server | undefined;
  let browser: Browser | undefined;
  let suite: SuiteSession | undefined;
  let current: TestRef | undefined;
  let errors: string[] = [];

  const ensureBrowser = async (): Promise<Browser> => {
    if (browser !== undefined) return browser;
    const { chromium } = await loadPlaywright();
    try {
      browser = await chromium.launch({
        env: withoutToken(process.env),
        ...(web.channel === undefined ? {} : { channel: web.channel }),
      });
    } catch (error) {
      throw new SetupFailure(
        `the browser does not start (install it with \`bunx playwright-core install chromium\`): ${errorText(error)}`,
      );
    }
    return browser;
  };

  const ensureUrl = async (): Promise<string> => {
    if (web.start === undefined) return web.url;
    server ??= await startServer(web, run.outDir);
    return server.url;
  };

  const openSuite = async (test: TestRef): Promise<SuiteSession> => {
    const url = await ensureUrl();
    const context = await (
      await ensureBrowser()
    ).newContext({ viewport: web.viewport });
    const page = await context.newPage();
    page.on('pageerror', (error) => {
      errors = [...errors, `page error: ${error.message}`].slice(-ERRORS_KEPT);
    });
    page.on('console', (message) => {
      if (message.type() === 'error')
        errors = [...errors, `console: ${message.text()}`].slice(-ERRORS_KEPT);
    });
    let video: string | undefined;
    if (run.record) {
      mkdirSync(run.outDir, { recursive: true });
      video = join(run.outDir, `${test.slug}.webm`);
      await page.screencast.start({ path: video, size: web.viewport });
      await page.screencast.showActions();
    }
    await page.goto(url);
    if (web.ready !== undefined)
      await page
        .locator(web.ready)
        .first()
        .waitFor({ timeout: web.readyMs })
        .catch((error: unknown) => {
          throw new SetupFailure(
            `${url} did not show ${web.ready ?? ''} within ${String(web.readyMs / 1000)} s: ${errorText(error)}`,
          );
        });
    if (video !== undefined) await page.screencast.showChapter(test.title);
    return { slug: test.slug, url, context, page, video };
  };

  return {
    open: async (test, guard) => {
      guard();
      suite ??= await openSuite(test);
      return webApp(suite.page, suite.url, guard);
    },
    startTest: async (test) => {
      current = test;
      errors = [];
      if (suite?.video !== undefined)
        await suite.page.screencast.showChapter(current.title);
    },
    endSuite: async () => {
      const ended = suite;
      suite = undefined;
      if (ended === undefined) return undefined;
      if (ended.video !== undefined)
        await ended.page.screencast.stop().catch(() => undefined);
      await ended.context.close().catch(() => undefined);
      return ended.video;
    },
    diagnostics: () =>
      Promise.resolve(errors.length === 0 ? undefined : errors.join('\n')),
    close: async () => {
      await suite?.context.close().catch(() => undefined);
      suite = undefined;
      await browser?.close().catch(() => undefined);
      browser = undefined;
      await server?.stop();
      server = undefined;
    },
  } satisfies Adapter;
};

/** Playwright as the repo installed it; a repo without it gets the line that installs it. */
export async function loadPlaywright(
  load: () => Promise<Playwright> = async () => import('playwright-core'),
): Promise<Playwright> {
  try {
    return await load();
  } catch (error) {
    const { playwrightVersion } = await harnessFacts();
    throw new SetupFailure(
      `the web acceptance needs playwright-core, and it does not load here (install it with \`bun add --dev --exact playwright-core@${playwrightVersion}\`, then \`bunx playwright-core install chromium\`): ${errorText(error)}`,
    );
  }
}

/** The entry's settings, checked; throws on a bad key. */
export function parseWebSettings(
  settings: Readonly<Record<string, unknown>>,
): WebSettings {
  const {
    url,
    start,
    ready,
    readyMs = DEFAULT_READY_MS,
    viewport,
    channel,
  } = settings;
  const where = 'harness.config.ts: an acceptance project with adapter web';
  if (typeof url !== 'string' || !/^https?:\/\//.test(url))
    throw new Error(`${where} needs a url (http or https)`);
  if (
    start !== undefined &&
    !(
      Array.isArray(start) &&
      start.length > 0 &&
      start.every((part) => typeof part === 'string')
    )
  )
    throw new Error(`${where}: start must be a command (a list of strings)`);
  if (start === undefined && url.includes('{port}'))
    throw new Error(`${where}: a url with {port} needs a start command`);
  if (ready !== undefined && typeof ready !== 'string')
    throw new Error(`${where}: ready must be a selector`);
  if (typeof readyMs !== 'number' || readyMs <= 0)
    throw new Error(`${where}: readyMs must be a positive number`);
  if (
    viewport !== undefined &&
    !(
      isRecord(viewport) &&
      typeof viewport.width === 'number' &&
      typeof viewport.height === 'number'
    )
  )
    throw new Error(`${where}: viewport must be { width, height }`);
  if (channel !== undefined && typeof channel !== 'string')
    throw new Error(`${where}: channel must be a browser channel name`);
  return {
    url,
    ...(start === undefined ? {} : { start: start.map(String) }),
    ...(ready === undefined ? {} : { ready }),
    readyMs,
    viewport:
      viewport === undefined
        ? DEFAULT_VIEWPORT
        : { width: Number(viewport.width), height: Number(viewport.height) },
    ...(channel === undefined ? {} : { channel }),
  };
}

/** The handle a test drives: each call first checks the test still has time. */
function webApp(page: Page, url: string, guard: () => void): WebApp {
  const guarded =
    <A extends unknown[], R>(action: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      guard();
      return action(...args);
    };
  return {
    goto: guarded(async (path: string) => {
      await page.goto(new URL(path, url).href);
    }),
    click: guarded(async (selector: string) => {
      await page.locator(selector).first().click();
    }),
    fill: guarded(async (selector: string, text: string) => {
      await page.locator(selector).first().fill(text);
    }),
    press: guarded(async (key: string) => {
      await page.keyboard.press(key);
    }),
    sees: guarded(async (text: string, timeoutMs = SEES_MS) =>
      page
        .getByText(text)
        .first()
        .waitFor({ timeout: timeoutMs })
        .then(
          () => true,
          () => false,
        ),
    ),
    evaluate: async <T>(source: string): Promise<T> => {
      guard();
      return (await page.evaluate(`(${source})()`)) as T;
    },
    wait: guarded(async (ms: number) => {
      await page.waitForTimeout(ms);
    }),
    reload: guarded(async () => {
      await page.reload();
    }),
  };
}

/**
 * Starts the dev server on a free port and waits until its URL answers. Its
 * process group is killed on SIGINT, SIGTERM or exit of this process too, so
 * an interrupted run leaves no server behind; `stop` removes those handlers.
 */
export async function startServer(
  web: WebSettings,
  outDir: string,
): Promise<Server> {
  const port = await freePort();
  const url = web.url.replaceAll('{port}', String(port));
  const command = (web.start ?? []).map((part) =>
    part.replaceAll('{port}', String(port)),
  );
  mkdirSync(outDir, { recursive: true });
  const logFile = join(outDir, 'web-server.log');
  const log = openSync(logFile, 'w');
  let proc: Subprocess;
  try {
    proc = Bun.spawn(command, {
      env: { ...withoutToken(process.env), PORT: String(port) },
      stdin: 'ignore',
      stdout: log,
      stderr: log,
      detached: true,
    });
  } catch (error) {
    throw new SetupFailure(
      `the web server does not start (${command.join(' ')}): ${errorText(error)}`,
    );
  } finally {
    closeSync(log);
  }
  const { pid } = proc;
  const release = killOnExit(pid);
  const stop = async (): Promise<void> => {
    release();
    signalGroup(pid, 'SIGTERM');
    const ended = await Promise.race([
      proc.exited.then(() => true),
      Bun.sleep(STOP_WAIT_MS).then(() => false),
    ]);
    if (!ended) signalGroup(pid, 'SIGKILL');
  };
  const deadline = Date.now() + web.readyMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      await stop();
      throw new SetupFailure(
        `the web server ended before it answered (${command.join(' ')}):\n${await logTail(logFile)}`,
      );
    }
    if (await answers(url)) return { url, pid, stop };
    await Bun.sleep(POLL_MS);
  }
  await stop();
  throw new SetupFailure(
    `${url} did not answer within ${String(web.readyMs / 1000)} s (${command.join(' ')}):\n${await logTail(logFile)}`,
  );
}

/**
 * Kills the process group `pid` when this process ends or is interrupted;
 * the returned function removes the handlers. After an interrupt the signal
 * is raised again when no other handler is left, so the process still ends
 * as it would have.
 */
function killOnExit(pid: number): () => void {
  const onExit = (): void => {
    signalGroup(pid, 'SIGTERM');
  };
  const onSignal = (signal: NodeJS.Signals): void => {
    release();
    signalGroup(pid, 'SIGTERM');
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  const release = (): void => {
    process.off('exit', onExit);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  };
  process.on('exit', onExit);
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  return release;
}

async function answers(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(POLL_MS * 4),
      redirect: 'manual',
    });
    return response.status < 500;
  } catch {
    return false;
  }
}

async function logTail(file: string): Promise<string> {
  const text = await Bun.file(file)
    .text()
    .catch(() => '');
  return text.slice(-LOG_TAIL);
}

async function freePort(): Promise<number> {
  const probe = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(),
  });
  const port = probe.port;
  await probe.stop(true);
  if (port === undefined) throw new SetupFailure('no free port');
  return port;
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface WebSettings {
  readonly url: string;
  readonly start?: readonly string[];
  readonly ready?: string;
  readonly readyMs: number;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly channel?: string;
}

interface Playwright {
  readonly chromium: BrowserType;
}

interface SuiteSession {
  readonly slug: string;
  readonly url: string;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly video: string | undefined;
}

export interface Server {
  readonly url: string;
  /** The server's process id, which is also its process group. */
  readonly pid: number;
  readonly stop: () => Promise<void>;
}
