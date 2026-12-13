import { describe, expect, test } from 'bun:test';
import { normalize } from './outcome.ts';

const checks = (...passes: boolean[]) => ({
  componentResults: passes.map((pass, index) => ({
    pass,
    assertion: { metric: `check-${index}` },
  })),
});

describe('normalize', () => {
  test('a run whose checks all pass passes, with usage and the answer', () => {
    expect(
      normalize(
        {
          provider: { label: 'with' },
          response: {
            sessionId: 's',
            cost: 0.1,
            tokenUsage: { total: 100 },
            metadata: { numTurns: 3 },
          },
          gradingResult: checks(true, true),
        },
        'done',
      ),
    ).toEqual({
      arm: 'with',
      pass: true,
      failed: [],
      turns: 3,
      tokens: 100,
      costUsd: 0.1,
      answer: 'done',
    });
  });

  test('a failed check fails the run without rejecting it, though promptfoo fills `error`', () => {
    const outcome = normalize(
      {
        provider: { label: 'without' },
        error: 'check-1: exit 1',
        failureReason: 1,
        gradingResult: checks(true, false),
      },
      undefined,
    );
    expect(outcome.pass).toBe(false);
    expect(outcome.failed).toEqual(['check-1']);
    expect(outcome.rejected).toBeUndefined();
  });

  test('a provider error, a turn cap or a timeout rejects the run', () => {
    expect(
      normalize(
        {
          response: { error: 'Claude Agent SDK call failed: error_max_turns' },
          gradingResult: checks(false),
        },
        undefined,
      ).rejected,
    ).toContain('error_max_turns');
    expect(
      normalize({ error: 'timed out', failureReason: 2 }, undefined).rejected,
    ).toBe('timed out');
    expect(normalize({}, undefined).rejected).toBe('no check ran');
  });
});
