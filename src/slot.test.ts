import { describe, expect, test } from 'bun:test';
import { mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { testTempDir } from './machine/test-temp.ts';
import { BUSY, acquireSlot, holders, slot, slotDir } from './slot.ts';
import type { SlotKind } from './slot.ts';
import { tempRepo } from './stack/test-repo.ts';

async function setup(): Promise<{
  env: Record<string, string | undefined>;
  dir: string;
  a: string;
  b: string;
}> {
  const state = await realpath(await testTempDir('slot-state-'));
  const first = await tempRepo('lf-slot-a-');
  const second = await tempRepo('lf-slot-b-');
  const env = { ...first.env, LOOPFACTORY_STATE_DIR: state };
  return { env, dir: slotDir(env), a: first.repo, b: second.repo };
}

function capture(): {
  io: { log: (l: string) => void; error: (l: string) => void };
  out: string[];
  err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { log: (l) => out.push(l), error: (l) => err.push(l) },
    out,
    err,
  };
}

function hold(
  kind: SlotKind,
  dir: string,
  cwd: string,
  testSlots = 2,
): ReturnType<typeof acquireSlot> {
  return acquireSlot(kind, {
    dir,
    cwd,
    pid: process.pid,
    waitMs: 0,
    testSlots,
  });
}

describe('slot', () => {
  test('a heavy slot taken in one repo blocks the same slot in a second repo', async () => {
    const { env, dir, a, b } = await setup();
    const release = await hold('heavy', dir, a);
    expect(release).toBeDefined();
    const { io, err } = capture();
    expect(await slot(['heavy', '--wait', '0', '--', 'true'], io, b, env)).toBe(
      BUSY,
    );
    expect(err.at(-1)).toBe(
      `slot: heavy slot busy (heavy pid ${process.pid} in ${a})`,
    );
    expect(await slot(['test', '--wait', '0', '--', 'true'], io, b, env)).toBe(
      BUSY,
    );
    await release?.();
    expect(
      await slot(
        ['heavy', '--wait', '0', '--', 'sh', '-c', 'exit 3'],
        io,
        b,
        env,
      ),
    ).toBe(3);
    expect(await holders(dir)).toEqual([]);
  });

  test('test slots admit LOOPFACTORY_TEST_SLOTS runs and hold back a heavy one', async () => {
    const { env, dir, a, b } = await setup();
    const first = await hold('test', dir, a, 2);
    const second = await hold('test', dir, b, 2);
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(await hold('test', dir, b, 2)).toBeUndefined();
    const { io } = capture();
    expect(await slot(['heavy', '--wait', '0', '--', 'true'], io, b, env)).toBe(
      BUSY,
    );
    expect(
      await slot(['test', '--wait', '0', '--', 'true'], io, b, {
        ...env,
        LOOPFACTORY_TEST_SLOTS: '3',
      }),
    ).toBe(0);
    await first?.();
    await second?.();
  });

  test('waits for the slot to free', async () => {
    const { env, dir, a, b } = await setup();
    const release = await hold('heavy', dir, a);
    setTimeout(() => void release?.(), 300);
    const { io } = capture();
    expect(
      await slot(['heavy', '--wait', '10', '--', 'true'], io, b, env),
    ).toBe(0);
  });

  test('waiting runs get the slot in the order they came', async () => {
    const { env, dir, a, b } = await setup();
    const release = await hold('heavy', dir, a);
    const { io } = capture();
    const order = join(b, 'order');
    const run = async (name: string): Promise<number> =>
      slot(['heavy', '--', 'sh', '-c', `echo ${name} >> ${order}`], io, b, env);
    const first = run('first');
    await Bun.sleep(50);
    const second = run('second');
    await Bun.sleep(50);
    // A newcomer that does not wait may not overtake them.
    await release?.();
    expect(await hold('test', dir, a)).toBeUndefined();
    expect(await Promise.all([first, second])).toEqual([0, 0]);
    expect(await Bun.file(order).text()).toBe('first\nsecond\n');
  });

  test('a ticket of an ended run holds back nobody', async () => {
    const { dir, a } = await setup();
    await mkdir(join(dir, 'queue'), { recursive: true });
    const ended = Bun.spawn(['true']);
    await ended.exited;
    await writeFile(
      join(dir, 'queue', '1-old.json'),
      JSON.stringify({ pid: ended.pid }),
    );
    const release = await hold('heavy', dir, a);
    expect(release).toBeDefined();
    await release?.();
    expect(await readdir(join(dir, 'queue'))).toEqual([]);
  });

  test('--max ends a hanging command with what it started and frees the slot', async () => {
    const { env, dir, b } = await setup();
    const { io, err } = capture();
    const pidFile = join(b, 'child');
    const code = await slot(
      [
        'heavy',
        '--max',
        '0.02',
        '--',
        'sh',
        '-c',
        // The second one leads a group of its own, as a toolchain step does.
        `sleep 60 & echo $! > ${pidFile}; perl -e 'setpgrp; exec "sleep", "60"' & echo $! >> ${pidFile}; wait`,
      ],
      io,
      b,
      env,
    );
    expect(code).toBe(124);
    expect(err.at(-1)).toBe('slot: ended after 0.02 minutes (--max)');
    const pids = (await Bun.file(pidFile).text()).trim().split('\n');
    expect(pids).toHaveLength(2);
    await Bun.sleep(100);
    for (const pid of pids)
      expect(() => process.kill(Number(pid), 0)).toThrow();
    expect(await holders(dir)).toEqual([]);
    expect(
      await slot(
        ['heavy', '--max', '1', '--', 'sh', '-c', 'exit 3'],
        io,
        b,
        env,
      ),
    ).toBe(3);
  });

  test('a holder whose process ended frees its slot', async () => {
    const { dir, a } = await setup();
    const ended = Bun.spawn(['true']);
    await ended.exited;
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'heavy-dead.json'),
      JSON.stringify({ kind: 'heavy', pid: ended.pid, cwd: a, since: 'x' }),
    );
    const release = await hold('heavy', dir, a);
    expect(release).toBeDefined();
    expect((await holders(dir)).map((holder) => holder.kind)).toEqual([
      'heavy',
    ]);
    await release?.();
  });

  test('a holder whose pid was reused by another process frees its slot', async () => {
    const { dir, a } = await setup();
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'heavy-reused.json'),
      JSON.stringify({
        kind: 'heavy',
        pid: process.pid,
        started: 'Thu Jan  1 00:00:00 1970',
        cwd: a,
        since: 'x',
      }),
    );
    expect(await holders(dir)).toEqual([]);
    const release = await hold('heavy', dir, a);
    expect(release).toBeDefined();
    await release?.();
  });

  test('a mutex left by an ended process is broken', async () => {
    const { dir, a } = await setup();
    const ended = Bun.spawn(['true']);
    await ended.exited;
    await mkdir(join(dir, 'mutex'), { recursive: true });
    await writeFile(
      join(dir, 'mutex', 'owner.json'),
      JSON.stringify({ pid: ended.pid, token: 'old' }),
    );
    const release = await acquireSlot('heavy', {
      dir,
      cwd: a,
      pid: process.pid,
      waitMs: 3000,
      testSlots: 2,
    });
    expect(release).toBeDefined();
    await release?.();
    expect(await readdir(dir)).toEqual(['queue']);
  });

  test('status and a busy report only read: they never remove a holder file', async () => {
    const { env, dir, a } = await setup();
    const ended = Bun.spawn(['true']);
    await ended.exited;
    await mkdir(dir, { recursive: true });
    const dead = join(dir, 'test-dead.json');
    await writeFile(
      dead,
      JSON.stringify({ kind: 'test', pid: ended.pid, cwd: a, since: 'x' }),
    );
    const { io, out } = capture();
    expect(await slot(['status'], io, a, env)).toBe(0);
    expect(out).toEqual([]);
    expect(await Bun.file(dead).exists()).toBe(true);
  });

  test('status lists the holders', async () => {
    const { env, dir, a } = await setup();
    const release = await hold('heavy', dir, a);
    const { io, out } = capture();
    expect(await slot(['status'], io, a, env)).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toStartWith(`heavy  pid ${process.pid}  ${a}  since `);
    await release?.();
  });

  test('refuses a lock directory inside a repo, and bad arguments', async () => {
    const { env, a } = await setup();
    const { io, err } = capture();
    expect(
      await slot(['status'], io, a, {
        ...env,
        LOOPFACTORY_STATE_DIR: join(a, 'state'),
      }),
    ).toBe(2);
    expect(err.at(-1)).toContain('lies inside a repo');
    for (const args of [
      [],
      ['heavy'],
      ['heavy', '--'],
      ['light', '--', 'true'],
      ['heavy', '--wait', '--', 'true'],
      ['heavy', '--wait', '-1', '--', 'true'],
    ])
      expect(await slot(args, io, a, env)).toBe(2);
  });
});
