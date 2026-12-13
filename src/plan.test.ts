import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  checkPlan,
  checkPlanFiles,
  parsePlan,
  plan,
  planPaths,
  sentencesOf,
  waves,
} from './plan.ts';
import type { PlanTask } from './plan.ts';

const FIXTURES = join(import.meta.dir, 'fixtures', 'plan');

function fixture(name: string): { plan: string; spec: string } {
  return {
    plan: join(FIXTURES, `${name}.plan.yaml`),
    spec: join(FIXTURES, `${name}.md`),
  };
}

function task(id: string, files: string[], dependsOn: string[] = []): PlanTask {
  return { id, goal: id, files, dependsOn, interface: 'x()', covers: ['AC-1'] };
}

function capture(): {
  io: { log: (l: string) => void; error: (l: string) => void };
  out: string[];
  err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { log: (line) => out.push(line), error: (line) => err.push(line) },
    out,
    err,
  };
}

describe('plan check on fixtures', () => {
  test('a valid plan prints capped waves in plan order', async () => {
    const { io, out, err } = capture();
    const code = await plan(['check', fixture('store-order').plan], io);
    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(out.slice(1)).toEqual([
      'wave 1: T1, T2, T5',
      'wave 2: T3',
      'wave 3: T4',
    ]);
  });

  test('--cap limits each wave', async () => {
    const { io, out } = capture();
    const code = await plan(
      ['check', fixture('store-order').plan, '--cap', '2'],
      io,
    );
    expect(code).toBe(0);
    expect(out.slice(1)).toEqual([
      'wave 1: T1, T2',
      'wave 2: T3, T5',
      'wave 3: T4',
    ]);
  });

  test('rejects two independent tasks that share a file or a folder', async () => {
    const { plan: path, spec } = fixture('overlap');
    const result = await checkPlanFiles(path, spec, 3);
    expect(result.problems).toEqual([
      'T1 and T2 both touch packages/store/src/order.ts but neither depends on the other',
    ]);
    expect(result.waves).toEqual([]);
  });

  test('rejects a cycle and names it', async () => {
    const { io, err } = capture();
    const code = await plan(['check', fixture('cycle').plan], io);
    expect(code).toBe(1);
    expect(err).toEqual([
      'plan check: depends_on has a cycle: T1 → T3 → T2 → T1',
    ]);
  });

  test('rejects an uncovered sentence and an unknown one', async () => {
    const { plan: path, spec } = fixture('uncovered');
    const result = await checkPlanFiles(path, spec, 3);
    expect(result.problems).toEqual([
      'T1 covers AC-7, which is not in the spec',
      'AC-2 is covered by no task',
      'AC-3 is covered by no task',
    ]);
  });

  test('a missing spec is a problem, not a crash', async () => {
    const result = await checkPlanFiles(
      fixture('store-order').plan,
      join(FIXTURES, 'absent.md'),
      3,
    );
    expect(result.problems).toEqual([
      `spec ${join(FIXTURES, 'absent.md')} not found (the plan sits next to it)`,
    ]);
  });

  test('usage errors exit 2', async () => {
    for (const args of [
      [],
      ['check'],
      ['check', 'Not_A_Slug'],
      ['check', 'x', '--cap', '0'],
      ['waves', 'x'],
    ]) {
      const { io } = capture();
      expect(await plan(args, io)).toBe(2);
    }
  });
});

describe('parsePlan', () => {
  test('reports every malformed field and unknown key', () => {
    const parsed = parsePlan(
      [
        'tasks:',
        '  - id: X1',
        '    goal: ""',
        '    files: []',
        '    interface: f()',
        '  - id: T2',
        '    goal: ok',
        '    files: [a.ts]',
        '    interface: g()',
        '    depends-on: [T1]',
      ].join('\n'),
    );
    expect(parsed.tasks).toBeUndefined();
    expect(parsed.problems).toEqual([
      'task 1: id must look like T1',
      'task 1: goal must be a non-empty string',
      'task 1: files must be a non-empty list of strings',
      'T2: unknown key depends-on',
    ]);
  });

  test('rejects duplicate ids, a missing list and non-YAML', () => {
    expect(
      parsePlan(
        'tasks:\n  - {id: T1, goal: a, files: [a], interface: a}\n  - {id: T1, goal: b, files: [b], interface: b}\n',
      ).problems,
    ).toEqual(['T1 appears twice']);
    expect(parsePlan('steps: []').problems).toEqual([
      'the plan has no `tasks:` list',
    ]);
    expect(parsePlan('tasks: [').problems[0]).toStartWith('not YAML');
  });

  test('defaults depends_on and covers to empty and strips ./', () => {
    const parsed = parsePlan(
      'tasks:\n  - {id: T1, goal: a, files: [./src/a.ts], interface: a()}\n',
    );
    expect(parsed.tasks).toEqual([
      {
        id: 'T1',
        goal: 'a',
        files: ['src/a.ts'],
        dependsOn: [],
        interface: 'a()',
        covers: [],
      },
    ]);
  });
});

describe('checkPlan', () => {
  test('a shared file is fine when one task depends on the other transitively', () => {
    const tasks = [
      task('T1', ['a.ts']),
      task('T2', ['b.ts'], ['T1']),
      task('T3', ['a.ts'], ['T2']),
    ];
    const result = checkPlan(tasks, ['AC-1'], 3);
    expect(result.problems).toEqual([]);
    expect(result.waves).toEqual([['T1'], ['T2'], ['T3']]);
  });

  test('unknown and self dependencies are problems', () => {
    const result = checkPlan(
      [task('T1', ['a.ts'], ['T1']), task('T2', ['b.ts'], ['T9'])],
      ['AC-1'],
      3,
    );
    expect(result.problems).toEqual([
      'T1 depends on itself',
      'T2 depends on T9, which is not in the plan',
    ]);
  });

  test('a spec without sentences fails', () => {
    expect(checkPlan([task('T1', ['a.ts'])], [], 3).problems).toContain(
      'the spec lists no acceptance sentence (`- AC-1: …`)',
    );
  });

  test('independent tasks with disjoint files share a wave', () => {
    expect(waves([task('T1', ['a.ts']), task('T2', ['b.ts'])], 3)).toEqual([
      ['T1', 'T2'],
    ]);
  });
});

describe('sentencesOf and planPaths', () => {
  test('reads list items that start with an AC id, bold or not', () => {
    expect(
      sentencesOf(
        '- **AC-1** one\n* AC-2: two\n  - __AC-3__ three\nAC-4 prose\n- see AC-5\n- AC-1 again\n1. AC-6 numbered\n2) **AC-7** numbered\n```md\n- AC-8 in code\n```\n',
      ),
    ).toEqual(['AC-1', 'AC-2', 'AC-3', 'AC-6', 'AC-7']);
  });

  test('a slug resolves under docs/specs; a path keeps its folder', () => {
    expect(planPaths('store-order', '/r')).toEqual({
      plan: '/r/docs/specs/store-order.plan.yaml',
      spec: '/r/docs/specs/store-order.md',
    });
    expect(planPaths('x/a.plan.yaml', '/r')).toEqual({
      plan: '/r/x/a.plan.yaml',
      spec: '/r/x/a.md',
    });
    expect(planPaths('x/a.yaml', '/r')).toBeUndefined();
  });
});
