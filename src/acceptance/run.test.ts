import { afterAll, describe, expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Adapter, AdapterFactory } from './adapter.ts';
import { parseAcceptanceSection } from './config.ts';
import { runAcceptance, sentenceNumber, suiteLine } from './run.ts';
import type { RunOptions } from './run.ts';

const SUITE = join(import.meta.dir, 'suite.ts');
const base = realpathSync(
  mkdtempSync(join(tmpdir(), 'lf-test-acceptance-run-')),
);
afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

let roots = 0;

/** A repo root with the given suites (`slug` → tests source) and issue drafts. */
function root(
  suites: Record<string, string>,
  drafts: readonly string[] = [],
  options = '',
): string {
  roots += 1;
  const dir = join(base, `root-${String(roots)}`);
  mkdirSync(join(dir, 'acceptance'), { recursive: true });
  mkdirSync(join(dir, 'docs', 'issues'), { recursive: true });
  for (const [slug, tests] of Object.entries(suites))
    writeFileSync(
      join(dir, 'acceptance', `${slug}.spec.ts`),
      `import { acceptance } from ${JSON.stringify(SUITE)};\nexport const suite = acceptance(${JSON.stringify(slug)}, ${tests}${options === '' ? '' : `, ${options}`});\n`,
    );
  for (const draft of drafts)
    writeFileSync(
      join(dir, 'docs', 'issues', `${draft}.md`),
      '---\ntype: Issue\n---\n',
    );
  return dir;
}

/** An adapter that records what the runner told it; its app is a plain object. */
function fakeAdapter(calls: string[], openMs = 0): AdapterFactory {
  return (settings, run) => {
    calls.push(
      `create ${String(settings.adapter)} record=${String(run.record)}`,
    );
    return {
      open: async (test, guard) => {
        calls.push(`open ${test.title}`);
        await Bun.sleep(openMs);
        return {
          act: () => {
            guard();
            calls.push('act');
          },
        };
      },
      startTest: (test) => {
        calls.push(`start ${test.title}`);
        return Promise.resolve();
      },
      endSuite: (slug) => {
        calls.push(`end ${slug}`);
        return Promise.resolve(
          run.record ? join(run.outDir, `${slug}.webm`) : undefined,
        );
      },
      diagnostics: () => Promise.resolve('console: boom'),
      close: () => {
        calls.push('close');
        return Promise.resolve();
      },
    } satisfies Adapter;
  };
}

function options(
  dir: string,
  calls: string[],
  extra: Partial<RunOptions> = {},
): RunOptions {
  return {
    root: dir,
    config: parseAcceptanceSection({ projects: { app: { adapter: 'fake' } } }),
    issuesDir: 'docs/issues',
    slugs: [],
    record: false,
    code: () => Promise.resolve({ key: 'k1', dirty: false }),
    adapters: new Map([['fake', fakeAdapter(calls)]]),
    ...extra,
  };
}

const FAILING = `[{ title: '1. The visitor sees a sign-in button.', run: async (t) => { t.check(false, 'the visitor should have seen a sign-in button'); } }]`;

describe('runAcceptance', () => {
  test("an open issue's failing test is pending; a closed issue's fails the run", async () => {
    const open = await runAcceptance(
      options(root({ signin: FAILING }, ['signin']), []),
    );
    expect(open.results.map((result) => result.status)).toEqual(['pending']);
    const closed = await runAcceptance(options(root({ signin: FAILING }), []));
    expect(closed.results.map((result) => result.status)).toEqual(['failed']);
    expect(closed.results[0]?.message).toBe(
      'the visitor should have seen a sign-in button',
    );
  });

  test('a suite naming its issue is pending while that issue is open', async () => {
    const dir = root(
      { 'signin-more': FAILING },
      ['signin'],
      "{ issue: 'signin' }",
    );
    const report = await runAcceptance(options(dir, []));
    expect(report.results[0]?.status).toBe('pending');
  });

  test('runs suites in name order through one adapter, a chapter per test, and closes it', async () => {
    const calls: string[] = [];
    const tests = `[
      { title: '1. The app starts.', run: async (t) => { const app = await t.app(); app.act(); } },
      { title: '2. The app stays.', run: async (t) => { await t.app(); } },
    ]`;
    const dir = root({ b: tests, a: tests });
    const report = await runAcceptance(options(dir, calls, { record: true }));
    expect(
      report.results.map((result) => `${result.slug} ${result.status}`),
    ).toEqual(['a passed', 'a passed', 'b passed', 'b passed']);
    expect(calls).toEqual([
      'create fake record=true',
      'start 1. The app starts.',
      'open 1. The app starts.',
      'act',
      'start 2. The app stays.',
      'open 2. The app stays.',
      'end a',
      'start 1. The app starts.',
      'open 1. The app starts.',
      'act',
      'start 2. The app stays.',
      'open 2. The app stays.',
      'end b',
      'close',
    ]);
    expect([...report.videos.keys()]).toEqual(['a', 'b']);
    expect(report.videos.get('a')).toBe(
      join(dir, 'tmp', 'acceptance', 'a.webm'),
    );
  });

  test("a failed test's message carries the adapter's diagnostics", async () => {
    const tests = `[{ title: '1. The app starts.', run: async (t) => { await t.app(); t.check(false, 'it did not'); } }]`;
    const report = await runAcceptance(options(root({ boot: tests }), []));
    expect(report.results[0]?.message).toBe(
      'it did not\nDiagnostics:\nconsole: boom',
    );
  });

  test('a test without t.app() needs no adapter', async () => {
    const calls: string[] = [];
    const tests = `[{ title: '1. Nothing to open.', run: async (t) => { t.check(true, 'fine'); } }]`;
    const report = await runAcceptance(options(root({ plain: tests }), calls));
    expect(report.results[0]?.status).toBe('passed');
    expect(calls).toEqual([]);
  });

  test('skips slow tests unless asked or the suite is named', async () => {
    const tests = `[{ title: '1. A long one.', slow: true, run: async () => {} }]`;
    const dir = root({ long: tests });
    const skipped = await runAcceptance(options(dir, []));
    expect(skipped.results[0]?.status).toBe('skipped');
    const named = await runAcceptance(options(dir, [], { slugs: ['long'] }));
    expect(named.results[0]?.status).toBe('passed');
    const slow = await runAcceptance(options(dir, [], { slow: true }));
    expect(slow.results[0]?.status).toBe('passed');
  });

  test('--only runs the named sentences of the one suite named', async () => {
    const tests = `[
      { title: '1. One.', run: async () => {} },
      { title: '2. Two.', run: async () => {} },
      { title: '3. Three.', run: async () => {} },
    ]`;
    const dir = root({ three: tests, other: tests });
    const report = await runAcceptance(
      options(dir, [], { slugs: ['three'], only: [1, 3] }),
    );
    expect(report.results.map((result) => result.status)).toEqual([
      'passed',
      'skipped',
      'passed',
    ]);
    expect(
      await failure(runAcceptance(options(dir, [], { only: [1] }))),
    ).toContain('exactly one suite');
    expect(
      await failure(
        runAcceptance(options(dir, [], { slugs: ['three'], only: [4] })),
      ),
    ).toContain('has no sentence 4; it has 1, 2, 3');
  });

  test('a test over its limit fails, and its further calls are refused', async () => {
    const calls: string[] = [];
    const tests = `[{ title: '1. Too slow.', limitMs: 100, run: async (t) => { const app = await t.app(); await Bun.sleep(300); app.act(); } }]`;
    const report = await runAcceptance(options(root({ slow: tests }), calls));
    expect(report.results[0]?.status).toBe('failed');
    expect(report.results[0]?.message).toContain('took longer than 0.1 s');
    await Bun.sleep(300);
    expect(calls).not.toContain('act');
  });

  test("the time the adapter spends starting the app does not count toward a test's limit", async () => {
    const calls: string[] = [];
    const tests = `[{ title: '1. Slow start.', limitMs: 150, run: async (t) => { await t.app(); } }]`;
    const report = await runAcceptance({
      ...options(root({ start: tests }), calls),
      adapters: new Map([['fake', fakeAdapter(calls, 400)]]),
    });
    expect(report.results[0]?.status).toBe('passed');
  });

  test('t.kept builds once and reuses the answer on the same code', async () => {
    const tests = `[{ title: '1. Kept.', run: async (t) => {
      const answer = await t.kept('seed', async (dir) => { await Bun.write(dir + '/state.txt', 'x'); return { built: Date.now() }; });
      globalThis.keptAnswers = [...(globalThis.keptAnswers ?? []), answer.built];
    } }]`;
    const dir = root({ keep: tests });
    await runAcceptance(options(dir, []));
    await runAcceptance(options(dir, []));
    const answers = (globalThis as unknown as { keptAnswers: number[] })
      .keptAnswers;
    expect(answers).toHaveLength(2);
    expect(answers[0]).toBe(answers[1] ?? -1);
  });

  test('refuses a suite that does not load, exports the wrong shape or names another slug', async () => {
    const dir = root({});
    writeFileSync(
      join(dir, 'acceptance', 'broken.spec.ts'),
      'export const suite = ;',
    );
    expect(
      await failure(runAcceptance(options(dir, [], { slugs: ['broken'] }))),
    ).toContain('does not load');
    writeFileSync(
      join(dir, 'acceptance', 'shape.spec.ts'),
      'export const suite = { slug: "shape" };',
    );
    expect(
      await failure(runAcceptance(options(dir, [], { slugs: ['shape'] }))),
    ).toContain('must export suite');
    writeFileSync(
      join(dir, 'acceptance', 'named.spec.ts'),
      `import { acceptance } from ${JSON.stringify(SUITE)};\nexport const suite = acceptance('other', []);\n`,
    );
    expect(
      await failure(runAcceptance(options(dir, [], { slugs: ['named'] }))),
    ).toContain('it must be named');
    expect(
      await failure(runAcceptance(options(dir, [], { slugs: ['missing'] }))),
    ).toContain('no suite');
  });

  test('a test calling t.app() without a configured project stops the run', async () => {
    const tests = `[{ title: '1. Opens.', run: async (t) => { await t.app(); } }]`;
    expect(
      await failure(
        runAcceptance({
          ...options(root({ open: tests }), []),
          config: parseAcceptanceSection(undefined),
        }),
      ),
    ).toContain('acceptance.projects has none');
  });
});

describe('sentenceNumber and suiteLine', () => {
  test('reads the number a title starts with', () => {
    expect(sentenceNumber('12. The app starts.')).toBe(12);
    expect(sentenceNumber('The app starts.')).toBeUndefined();
  });

  test('says how long a suite took under which load', () => {
    expect(
      suiteLine({
        slug: 'a',
        ms: 83_400,
        loadStart: 9.06,
        loadEnd: 14,
        cores: 14,
      }),
    ).toBe(
      'a: suite took 83 s; load average 9.1 at start, 14.0 at end, on 14 cores',
    );
  });
});

/** The message `promise` rejects with; empty when it resolves. */
async function failure(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => '',
    (error: unknown) =>
      error instanceof Error ? error.message : String(error),
  );
}
