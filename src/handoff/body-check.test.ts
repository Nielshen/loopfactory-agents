import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_BODY_RULES,
  bodyProblems,
  bodyWarnings,
  handoffContent,
  lessonProblems,
  lessonsOf,
  parseLesson,
  pullRequestRefs,
} from './body-check.ts';

/** A complete body whose handoff ends with `lines`. */
function body(...lines: string[]): string {
  return [
    '## Summary',
    '',
    'Adds the cart.',
    '',
    '## Findings',
    '',
    'None.',
    '',
    '<!-- handoff:start -->',
    '## Handoff',
    '',
    'State: T1 done.',
    'Friction: none',
    ...lines,
    '<!-- handoff:end -->',
  ].join('\n');
}

describe('Lesson lines', () => {
  test('a lesson with text and no arrow fails, quoting the lesson', () => {
    const problems = lessonProblems(body("Lesson: 'in' counts inherited keys"));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toStartWith(
      `the lesson "'in' counts inherited keys" names no rule: append "→ rule: <where>"`,
    );
    expect(
      bodyProblems(
        body("Lesson: 'in' counts inherited keys"),
        DEFAULT_BODY_RULES,
      ),
    ).toEqual(problems);
  });

  test('each valid form passes', () => {
    for (const line of [
      'Lesson: none',
      '- **Lesson:** none.',
      "Lesson: 'in' counts inherited keys → rule: oxlint bans 'in' on untrusted data (#41)",
      'Lesson: a retried send posted twice -> rule: kit#31 (stream message id from the client)',
      'Lesson: copies drift → rule: owner/repo#7',
      'Lesson: copies drift → rule: https://github.com/owner/repo/pull/7',
      'Lesson: copies drift → rule: `copies`',
      'Lesson: copies drift → rule: src/check/copies.ts',
      "Lesson: the admission CLI fills a field the real webhook doesn't → no rule possible: only a real cluster shows it; instead a server dry-run on dev in the rollout step",
      'Lesson: the dev server serves no config values -> no-rule: tool limit, recheck 2027-03-01',
      '> Lesson: none',
    ])
      expect({ line, problems: lessonProblems(body(line)) }).toEqual({
        line,
        problems: [],
      });
  });

  test('a rule with no place, a reason left out, an empty line and a missing lesson fail', () => {
    expect(
      lessonProblems(body('Lesson: x leaks → rule: a lint for it')),
    ).toEqual([
      'the lesson "x leaks" says where its rule is, but names no place: after "rule:" give a pull request (#12, repo#12 or its URL), a path with a file name, or a rule id in backticks, not a placeholder',
    ]);
    expect(lessonProblems(body('Lesson: x leaks → no rule possible:'))).toEqual(
      [
        'the lesson "x leaks" says no rule is possible but not why: give the reason in at least 3 words, and what catches it instead',
      ],
    );
    expect(lessonProblems(body('Lesson:'))[0]).toStartWith(
      'a "Lesson:" line of the handoff is empty',
    );
    expect(lessonProblems(body('Lesson: → rule: #4'))[0]).toStartWith(
      'the "Lesson:" line "→ rule: #4" names no lesson',
    );
  });

  test('placeholders, #0, a bare directory and a reason of a word or two are refused', () => {
    for (const line of [
      'x → rule: `TBD`',
      'x → rule: `-`',
      'x → rule: `...`',
      'x → rule: later/',
      'x → rule: #0',
      'x → rule: TODO, see a/b.c',
      'x → rule: n/a',
      '. → no rule possible: .',
      'x -> no-rule: -',
      'x → no rule possible: TBD',
      'x → no rule possible: tool limit',
      'TODO → rule: #4',
      'x → rule: `TBD later`',
      'x → rule: `todo: add`',
      'x → rule: `none yet`',
      'x → rule: `see below`',
      'x → rule: none, see #5',
      'x → no rule possible: soon we will see',
      "x → no rule possible: I don't know",
      'x → no rule possible: unknown for now really',
    ])
      expect({ line, form: parseLesson(line).form }).toEqual({
        line,
        form: 'invalid',
      });
    expect(parseLesson('x → no rule possible: tool limit').form).toBe(
      'invalid',
    );
    expect(lessonProblems(body('Lesson: x → no rule possible: n/a'))).toEqual([
      'the lesson "x" says no rule is possible but not why: give the reason in at least 3 words, and what catches it instead',
    ]);
  });

  test('"and/or" and an HTML entity are no place for a rule', () => {
    expect(parseLesson('x → rule: lint and/or test').form).toBe('invalid');
    expect(parseLesson('x → rule: a &#38; b').form).toBe('invalid');
  });

  test('every Lesson line counts, outside fenced code and comments only', () => {
    const text = body(
      'Lesson: none',
      'Lesson: second one',
      '```',
      'Lesson: in a fence',
      '```',
      '<!-- Lesson: in a comment -->',
    );
    expect(lessonProblems(text)).toHaveLength(1);
    expect(lessonsOf(text).map((lesson) => lesson.form)).toEqual([
      'none',
      'invalid',
    ]);
  });

  test('a body without Lesson lines has nothing to check', () => {
    expect(lessonProblems(body())).toEqual([]);
    expect(lessonProblems('## Summary\n\nx')).toEqual([]);
  });

  test('at warn a bad lesson is a warning, not a problem', () => {
    const text = body('Lesson: x leaks');
    const rules = { ...DEFAULT_BODY_RULES, lessons: 'warn' as const };
    expect(bodyProblems(text, rules)).toEqual([]);
    expect(bodyWarnings(text, rules)).toEqual(lessonProblems(text));
    expect(bodyWarnings(text)).toEqual([]);
  });

  test('a rule line keeps the pull requests it names', () => {
    expect(
      parseLesson(
        'x → rule: kit#31, #4 and https://github.com/owner/repo/pull/9, not a&#38;b',
      ),
    ).toEqual({
      form: 'rule',
      text: 'x',
      rule: 'kit#31, #4 and https://github.com/owner/repo/pull/9, not a&#38;b',
      refs: ['kit#31', '#4', 'https://github.com/owner/repo/pull/9'],
    });
    expect(pullRequestRefs('owner/repo#12 and src/a.ts')).toEqual([
      'owner/repo#12',
    ]);
  });

  test('a handoff of only Friction and Lesson lines is still empty', () => {
    expect(
      handoffContent('## Handoff\n\nFriction: none\nLesson: none'),
    ).toBeUndefined();
  });
});
