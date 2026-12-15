import { describe, expect, test } from 'bun:test';
import type { EvalRecord, RunResult } from '../eval/records.ts';
import { modelComparison, removal } from './removal.ts';
import type { NumberedRecord, RemovalInput } from './removal.ts';

const pass: RunResult = { pass: true, failed: [] };
const fail: RunResult = { pass: false, failed: ['x'] };

function ablation(
  name: string,
  runs: readonly RunResult[],
  without: readonly RunResult[],
  model = 'pinned',
): EvalRecord {
  const rate = (list: readonly RunResult[]): number =>
    list.filter((run) => run.pass).length / list.length;
  return {
    phase: 'ablation',
    case: name,
    targets: [],
    commit: 'abc',
    text_hash: 't',
    case_hash: 'c',
    model,
    runner: 'promptfoo@0.126.0',
    date: '2026-12-01T00:00:00Z',
    verdict: 'ablation',
    runs,
    without,
    delta: rate(runs) - rate(without),
  };
}

function numbered(records: readonly EvalRecord[]): NumberedRecord[] {
  return records.map((record, index) => ({ record, line: index + 1 }));
}

const base: RemovalInput = {
  items: [
    { target: 'skill:review-notes', shipped: '2026-10-02' },
    { target: 'skill:commit-style', shipped: '2026-10-03' },
    { target: 'skill:tidy-imports', shipped: '2026-10-03' },
    { target: 'skill:release-flow', shipped: '2026-10-04' },
    { target: 'skill:fresh', shipped: '2026-12-10' },
  ],
  uses: new Map([
    ['skill:review-notes', 21],
    ['skill:tidy-imports', 17],
  ]),
  sessionDays: 22,
  windowStart: '2026-11-13',
  cases: [
    { name: 'review-notes-cite', tags: ['skill:review-notes'] },
    { name: 'sorted-imports', tags: ['skill:tidy-imports'] },
    { name: 'tag-from-main', tags: ['skill:release-flow', 'insurance'] },
    { name: 'no-sleep', tags: ['lesson:no-sleep-poll'] },
    { name: 'renamed', tags: ['skill:gone', 'skill:review-notes'] },
  ],
  history: numbered([
    ablation('review-notes-cite', [pass, pass, pass], [fail, fail, pass]),
    ablation('sorted-imports', [pass, pass, pass], [pass, pass, pass]),
    ablation('no-sleep', [pass, pass, pass], [pass, pass, pass]),
    ablation('renamed', [pass, pass, pass], [fail, pass, pass]),
  ]),
  model: 'pinned',
};

describe('removal', () => {
  test('lists the unused item, the one that passes without it and the lesson, never insurance', () => {
    const found = removal(base);
    expect(found.candidates).toEqual([
      '- lesson:no-sleep-poll: ablation of no-sleep: with 3/3, without 3/3, delta 0 (evals/history.jsonl:3)',
      '- skill:commit-style: 0 uses since 2026-11-13, sessions on 22 days, shipped 2026-10-03',
      '- skill:tidy-imports: ablation of sorted-imports: with 3/3, without 3/3, delta 0 (evals/history.jsonl:2)',
    ]);
    expect(found.insurance).toEqual([
      '- skill:release-flow: insurance, 0 uses',
    ]);
  });

  test('needs enough session days, and the latest ablation on the pinned model', () => {
    const found = removal({
      ...base,
      sessionDays: 9,
      history: numbered([
        ...base.history.map(({ record }) => record),
        ablation('sorted-imports', [pass, pass, pass], [fail, fail, fail]),
        ablation('no-sleep', [pass, pass, pass], [pass, pass, pass], 'other'),
      ]),
    });
    expect(found.candidates).toEqual([
      '- lesson:no-sleep-poll: ablation of no-sleep: with 3/3, without 3/3, delta 0 (evals/history.jsonl:3)',
    ]);
  });

  test('a skill that no longer exists is never a candidate', () => {
    const found = removal({
      ...base,
      history: numbered([
        ablation('renamed', [pass, pass, pass], [pass, pass, pass]),
      ]),
    });
    expect(found.candidates.join('\n')).not.toContain('skill:gone');
    expect(found.candidates.join('\n')).toContain('skill:review-notes');
  });

  test('a case that fails in both arms is no reason to remove', () => {
    const found = removal({
      ...base,
      history: numbered([
        ablation('sorted-imports', [fail, fail, fail], [fail, fail, fail]),
      ]),
    });
    expect(found.candidates.join('\n')).not.toContain('tidy-imports');
  });

  test('an unused CLI verb is a candidate once the window covers it, unless insured', () => {
    const found = removal({
      ...base,
      items: [
        { target: 'verb:slot', shipped: '2026-10-01' },
        { target: 'verb:mutate', shipped: '2026-11-20' },
        { target: 'verb:review-external', shipped: '2026-10-01' },
        { target: 'verb:check', shipped: '2026-10-01' },
        { target: 'verb:ratchet', shipped: undefined },
      ],
      uses: new Map([['verb:check', 64]]),
      cases: [
        {
          name: 'foreign-pr-sandbox',
          tags: ['verb:review-external', 'insurance'],
        },
      ],
      history: [],
    });
    expect(found.candidates).toEqual([
      '- verb:slot: 0 uses since 2026-11-13, sessions on 22 days, shipped 2026-10-01',
    ]);
    expect(found.insurance).toEqual([
      '- verb:review-external: insurance, 0 uses',
    ]);
  });

  test('an ablation never makes a verb a candidate: it turns off the plugin, not the CLI', () => {
    const found = removal({
      ...base,
      items: [
        { target: 'skill:tidy-imports', shipped: '2026-10-03' },
        { target: 'verb:slot', shipped: '2026-10-01' },
      ],
      uses: new Map([
        ['skill:tidy-imports', 17],
        ['verb:slot', 5],
      ]),
      cases: [
        { name: 'sorted-imports', tags: ['skill:tidy-imports', 'verb:slot'] },
      ],
      history: numbered([
        ablation('sorted-imports', [pass, pass, pass], [pass, pass, pass]),
      ]),
    });
    expect(found.candidates).toEqual([
      '- skill:tidy-imports: ablation of sorted-imports: with 3/3, without 3/3, delta 0 (evals/history.jsonl:1)',
    ]);
  });

  test('a rejected run does not count', () => {
    const rejected = { ...pass, rejected: 'timeout' };
    const found = removal({
      ...base,
      history: numbered([
        ablation('sorted-imports', [pass, pass, rejected], [pass, pass, pass]),
      ]),
    });
    expect(found.candidates.join('\n')).not.toContain('tidy-imports');
  });
});

describe('modelComparison', () => {
  test('puts the pinned model beside the new one and marks what passes unaided', () => {
    const history = numbered([
      ablation('a', [pass, pass, pass], [fail, fail, fail]),
      ablation('a', [pass, pass, pass], [pass, pass, pass], 'next'),
      ablation('b', [pass, pass, pass], [fail, pass, fail], 'next'),
      ablation('c', [pass, pass, pass], [fail, fail, fail]),
    ]);
    expect(modelComparison(history, 'pinned', 'next')).toEqual([
      '- a: pinned with 3/3, without 0/3 | next with 3/3, without 3/3 (evals/history.jsonl:2) -> passes unaided',
      '- b: pinned not run | next with 3/3, without 1/3 (evals/history.jsonl:3)',
    ]);
    expect(modelComparison(history, 'pinned', 'none')).toEqual([
      '  (no ablation on this model yet)',
    ]);
  });
});
