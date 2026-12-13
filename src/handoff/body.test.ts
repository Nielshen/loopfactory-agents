import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_BODY_RULES,
  bodyProblems,
  bodyWarnings,
  handoffContent,
  markerProblems,
  pullRequestBodyProblems,
  writeProblems,
} from './body-check.ts';
import { closingKeywordProblems, closingRefs } from './closing-keywords.ts';
import {
  closingIssueNumbers,
  partOfIssueNumbers,
  readSection,
  removeSection,
  upsertSection,
  wrapSection,
} from './sections.ts';
import {
  listedStack,
  mergeStackOrder,
  newClosingProblems,
  placeStack,
  renderStack,
} from './stack-section.ts';

const BODY = [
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
  '<!-- handoff:end -->',
].join('\n');

describe('sections', () => {
  test('reads, replaces, inserts and removes a marked section', () => {
    expect(readSection(BODY, 'handoff')).toBe('## Handoff\n\nState: T1 done.');
    const replaced = upsertSection(
      BODY,
      'handoff',
      wrapSection('handoff', '## Handoff\n\nState: T2 done.'),
    );
    expect(readSection(replaced, 'handoff')).toContain('T2 done');
    expect(replaced.startsWith('## Summary')).toBe(true);
    const placed = upsertSection('## Summary\n\nx', 'plan', 'P', {
      before: /^## Summary/m,
    });
    expect(placed).toBe('P\n\n## Summary\n\nx');
    expect(removeSection(BODY, 'handoff').trimEnd().endsWith('None.')).toBe(
      true,
    );
  });

  test('ignores markers in fenced code and refuses broken ones', () => {
    const fenced = '```\n<!-- handoff:start -->\n```\n';
    expect(readSection(fenced, 'handoff')).toBeUndefined();
    expect(() => readSection('<!-- handoff:start -->\nx', 'handoff')).toThrow(
      'malformed handoff markers',
    );
    expect(() => wrapSection('x', '<!-- y:end -->')).toThrow('marker lines');
  });

  test('finds closing and part-of issue numbers', () => {
    expect(closingIssueNumbers(['Closes #7, #8', 'fixes #3'])).toEqual([3, 7]);
    expect(partOfIssueNumbers(['Part of #4'])).toEqual([4]);
  });
});

describe('body rules', () => {
  test('a complete body passes; missing and empty sections do not', () => {
    expect(bodyProblems(BODY, DEFAULT_BODY_RULES)).toEqual([]);
    const empty = BODY.replace('None.', '<!-- write None -->');
    expect(bodyProblems(empty, DEFAULT_BODY_RULES)).toEqual([
      'the "Findings" section is empty: fill it (write "None" when there is nothing)',
    ]);
    expect(
      bodyProblems('## Summary\n\nx', {
        headings: ['Summary', 'Risk'],
        handoff: true,
      }),
    ).toEqual([
      'the body has no "## Risk" (or "###") section, required by `prBody.headings` in harness.config.ts; `loopfactory handoff --init <file>` writes a skeleton',
      'the body has no handoff section: write it with `loopfactory handoff --write <file>`',
    ]);
  });

  test('a required section below the handoff is red', () => {
    const below = [
      '## Summary',
      '',
      'Adds the cart.',
      '',
      '<!-- handoff:start -->',
      '## Handoff',
      '',
      'State: T1 done.',
      '<!-- handoff:end -->',
      '',
      '## Findings',
      '',
      'None.',
    ].join('\n');
    expect(bodyProblems(below, DEFAULT_BODY_RULES)).toEqual([
      'the "Findings" section is below the handoff section: move it above <!-- handoff:start -->',
    ]);
  });

  test('a ### Findings section ends at the next heading of its level', () => {
    const body =
      '## Summary\n\nx\n\n## Review\n\n### Findings\n\n### Risk\n\nLow';
    expect(
      bodyProblems(body, { ...DEFAULT_BODY_RULES, handoff: false }),
    ).toEqual([
      'the "Findings" section is empty: fill it (write "None" when there is nothing)',
    ]);
  });

  test('an empty handoff placeholder fails even when not required', () => {
    const body = BODY.replace('State: T1 done.', '<!-- state -->');
    expect(bodyProblems(body, DEFAULT_BODY_RULES)).toEqual([
      'the handoff section is empty: write it with `loopfactory handoff --write <file>`',
    ]);
    expect(handoffContent('## Handoff\n\n<!-- x -->')).toBeUndefined();
  });

  test('markers, length and write problems', () => {
    expect(
      markerProblems('<!-- a:start -->\n<!-- b:start -->\n<!-- b:end -->'),
    ).toEqual([
      'the b section starts inside the a section',
      'the a section has a start marker without an end',
    ]);
    expect(writeProblems(BODY, BODY.replace('## Findings', ''))).toEqual([
      'the heading "## Findings" would disappear',
    ]);
    expect(writeProblems(BODY, removeSection(BODY, 'handoff'))).toEqual([
      'the handoff section would disappear',
    ]);
    const long = `${BODY}\n${'x'.repeat(70_000)}`;
    expect(bodyProblems(long, DEFAULT_BODY_RULES)[0]).toContain(
      "over GitHub's limit",
    );
    expect(bodyWarnings(`${BODY}${'x'.repeat(61_000)}`)).toHaveLength(1);
  });

  test('closing keywords below the top of a stack are refused', () => {
    expect(
      pullRequestBodyProblems(`${BODY}\n\nCloses #5`, DEFAULT_BODY_RULES, true),
    ).toEqual([]);
    expect(
      pullRequestBodyProblems(
        `${BODY}\n\nCloses #5`,
        DEFAULT_BODY_RULES,
        false,
      ),
    ).toEqual([
      'PR is below the top of its stack but says "Closes #5": only the stack\'s last PR closes the issue; write "Part of #5"',
    ]);
  });
});

describe('closing keywords', () => {
  test('reads code, negation and descriptions of other PRs', () => {
    expect(
      closingRefs(
        '`closes #1`\ndoes not close #2\nthe PR that fixes #3\nCloses #4',
      ).map((ref) => ref.kind),
    ).toEqual(['code', 'negated', 'phrase', 'plain']);
    expect(
      closingKeywordProblems(['Part of #4\nCloses #4'], { closes: true }),
    ).toEqual([
      'PR says both "Part of #4" and "Closes #4": the keyword closes #4 on merge; keep only one of them',
    ]);
  });
});

describe('stack section', () => {
  test('renders, lists and places the stack under the Summary', () => {
    const block = wrapSection(
      'stack',
      renderStack([3, 4], 4, {
        issue: 9,
        plan: 'docs/specs/shop.plan.yaml',
        top: true,
      }),
    );
    expect(block).toContain('Issue: #9');
    expect(block).toContain('2. **#4** ← this PR');
    const placed = placeStack(BODY, block);
    expect(placed.indexOf('### Stack')).toBeGreaterThan(
      placed.indexOf('Adds the cart.'),
    );
    expect(placed.indexOf('### Stack')).toBeLessThan(
      placed.indexOf('## Findings'),
    );
    expect(listedStack(placed)).toEqual([3, 4]);
    expect(placeStack(placed, block)).toBe(placed);
    const below = renderStack([3, 4], 3, {
      issue: 9,
      plan: undefined,
      top: false,
    });
    expect(below).toContain('Part of #9');
  });

  test('keeps merged PRs when the order grows', () => {
    expect(mergeStackOrder([3, 4], [4, 5])).toEqual([3, 4, 5]);
    expect(mergeStackOrder([4], [2, 4])).toEqual([2, 4]);
  });

  test('only new closing problems count', () => {
    expect(newClosingProblems('Closes #1', 'x\n\nCloses #1', false)).toEqual(
      [],
    );
    expect(newClosingProblems('x', 'Closes #1', false)).toHaveLength(1);
  });
});
