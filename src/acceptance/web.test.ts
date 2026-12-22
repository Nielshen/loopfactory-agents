import { afterAll, describe, expect, test } from 'bun:test';
import {
  mkdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { harnessFacts } from '../harness-facts.ts';
import { testTempDirSync } from '../machine/test-temp.ts';
import { parseAcceptanceSection } from './config.ts';
import { runAcceptance } from './run.ts';
import { SetupFailure } from './suite.ts';
import { loadPlaywright, parseWebSettings, startServer } from './web.ts';

const SUITE = join(import.meta.dir, 'suite.ts');
/** Whether the browser test runs: Chromium launches here, or the environment demands it. */
const BROWSER =
  process.env.LOOPFACTORY_BROWSER === '1' ||
  (await import('playwright-core').then(({ chromium }) =>
    chromium.launch().then(
      async (browser) => {
        await browser.close();
        return true;
      },
      () => false,
    ),
  ));
const base = realpathSync(testTempDirSync('acceptance-web-'));
afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('parseWebSettings', () => {
  test('fills the defaults', () => {
    expect(
      parseWebSettings({ adapter: 'web', url: 'http://127.0.0.1:5173/' }),
    ).toEqual({
      url: 'http://127.0.0.1:5173/',
      readyMs: 60_000,
      viewport: { width: 1280, height: 720 },
    });
  });

  test('keeps a start command, ready selector, viewport and channel', () => {
    expect(
      parseWebSettings({
        adapter: 'web',
        url: 'http://127.0.0.1:{port}/',
        start: ['bun', 'dev.ts', '{port}'],
        ready: '#app',
        readyMs: 5000,
        viewport: { width: 800, height: 600 },
        channel: 'chrome',
      }),
    ).toEqual({
      url: 'http://127.0.0.1:{port}/',
      start: ['bun', 'dev.ts', '{port}'],
      ready: '#app',
      readyMs: 5000,
      viewport: { width: 800, height: 600 },
      channel: 'chrome',
    });
  });

  test('refuses a missing url, a {port} without start and bad keys', () => {
    expect(() => parseWebSettings({ adapter: 'web' })).toThrow('needs a url');
    expect(() =>
      parseWebSettings({ adapter: 'web', url: 'http://127.0.0.1:{port}/' }),
    ).toThrow('needs a start command');
    expect(() =>
      parseWebSettings({ adapter: 'web', url: 'http://x/', start: [] }),
    ).toThrow('start must be');
    expect(() =>
      parseWebSettings({ adapter: 'web', url: 'http://x/', ready: 1 }),
    ).toThrow('ready must be');
    expect(() =>
      parseWebSettings({ adapter: 'web', url: 'http://x/', viewport: 'big' }),
    ).toThrow('viewport');
  });
});

describe('loadPlaywright', () => {
  test('names the exact install line when the repo has no playwright-core', async () => {
    const { playwrightVersion } = await harnessFacts();
    const failure = await loadPlaywright(async () =>
      Promise.reject(new Error("Cannot find package 'playwright-core'")),
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SetupFailure);
    expect(String(failure)).toContain(
      `\`bun add --dev --exact playwright-core@${playwrightVersion}\``,
    );
    expect(String(failure)).toContain("Cannot find package 'playwright-core'");
  });
});

describe('the web adapter in a browser', () => {
  // Acceptance runs locally, once per issue; CI installs no browser. Without
  // Playwright's Chromium this test is skipped, unless LOOPFACTORY_BROWSER=1
  // demands it, and then it fails.
  test.skipIf(!BROWSER)(
    'runs a fixture suite once against a started page and records a clip',
    async () => {
      const root = join(base, 'app');
      mkdirSync(join(root, 'acceptance'), { recursive: true });
      writeFileSync(
        join(root, 'server.ts'),
        [
          "const page = '<!doctype html><title>Fixture</title><main id=\"app\" data-ready><h1>Hello fixture</h1><button onclick=\"document.querySelector(\\'h1\\').textContent=\\'Clicked\\'\">Go</button></main>';",
          "Bun.serve({ hostname: '127.0.0.1', port: Number(process.env.PORT), fetch: () => new Response(page, { headers: { 'content-type': 'text/html' } }) });",
          '',
        ].join('\n'),
      );
      writeFileSync(
        join(root, 'acceptance', 'fixture.spec.ts'),
        `import { acceptance } from ${JSON.stringify(SUITE)};
export const suite = acceptance('fixture', [
  { title: '1. The page greets the visitor.', run: async (t) => {
    const app = await t.app();
    t.check(await app.sees('Hello fixture'), 'the page should have greeted');
  } },
  { title: '2. A click changes the greeting.', run: async (t) => {
    const app = await t.app();
    await app.click('button');
    t.check(await app.sees('Clicked'), 'the greeting should have changed');
    t.check((await app.evaluate('() => document.title')) === 'Fixture', 'the hook should answer');
  } },
]);
`,
      );
      const config = parseAcceptanceSection({
        projects: {
          app: {
            adapter: 'web',
            url: 'http://127.0.0.1:{port}/',
            start: [process.execPath, join(root, 'server.ts')],
            ready: '#app[data-ready]',
            viewport: { width: 640, height: 360 },
          },
        },
      });
      const report = await runAcceptance({
        root,
        config,
        issuesDir: 'docs/issues',
        slugs: [],
        record: true,
        code: () => Promise.resolve({ key: 'k', dirty: false }),
      });
      expect(
        report.results.map(
          (result) => `${result.status} ${result.message ?? ''}`,
        ),
      ).toEqual(['passed ', 'passed ']);
      const video = report.videos.get('fixture');
      expect(video).toBe(join(root, 'tmp', 'acceptance', 'fixture.webm'));
      expect(statSync(video ?? '').size).toBeGreaterThan(0);
    },
    90_000,
  );
});

describe('startServer', () => {
  test('kills the server group when the run is interrupted', async () => {
    const dir = join(base, 'interrupt');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'server.ts'),
      "Bun.serve({ hostname: '127.0.0.1', port: Number(process.env.PORT), fetch: () => new Response('ok') });\n",
    );
    writeFileSync(
      join(dir, 'run.ts'),
      [
        `import { startServer } from ${JSON.stringify(join(import.meta.dir, 'web.ts'))};`,
        `const server = await startServer({ url: 'http://127.0.0.1:{port}/', start: [process.execPath, ${JSON.stringify(join(dir, 'server.ts'))}], readyMs: 20_000, viewport: { width: 1, height: 1 } }, ${JSON.stringify(dir)});`,
        'console.log(server.pid);',
        'await Bun.sleep(60_000);',
        '',
      ].join('\n'),
    );
    const child = Bun.spawn([process.execPath, join(dir, 'run.ts')], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const reader = child.stdout.getReader();
    const first = await reader.read();
    const pid = Number(new TextDecoder().decode(first.value).trim());
    expect(alive(pid)).toBe(true);
    child.kill('SIGTERM');
    await child.exited;
    let gone = false;
    for (let tries = 0; tries < 50 && !gone; tries += 1) {
      gone = !alive(pid);
      await Bun.sleep(100);
    }
    expect(gone).toBe(true);
  }, 30_000);

  test('stop removes the exit handlers it added', async () => {
    const dir = join(base, 'stop');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'server.ts'),
      "Bun.serve({ hostname: '127.0.0.1', port: Number(process.env.PORT), fetch: () => new Response('ok') });\n",
    );
    const before = ['exit', 'SIGINT', 'SIGTERM'].map((event) =>
      process.listenerCount(event),
    );
    const server = await startServer(
      {
        url: 'http://127.0.0.1:{port}/',
        start: [process.execPath, join(dir, 'server.ts')],
        readyMs: 20_000,
        viewport: { width: 1, height: 1 },
      },
      dir,
    );
    expect(process.listenerCount('SIGTERM')).toBe((before[2] ?? 0) + 1);
    await server.stop();
    expect(
      ['exit', 'SIGINT', 'SIGTERM'].map((event) =>
        process.listenerCount(event),
      ),
    ).toEqual(before);
    expect(alive(server.pid)).toBe(false);
  }, 30_000);
});

/** Whether the process group `pid` still has a member. */
function alive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}
