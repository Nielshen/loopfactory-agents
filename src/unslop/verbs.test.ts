import { describe, expect, test } from 'bun:test';
import { CLI_SCRIPT } from '../usage/cli-verbs.ts';
import { runVerbs } from './verbs.ts';

describe('runVerbs', () => {
  test('reads run lines and run blocks of a workflow, never comments', () => {
    const workflow = [
      '# `loopfactory sweep` runs locally',
      'jobs:',
      '  release:',
      '    steps:',
      '      - name: Verify',
      '        run: bun run loopfactory release verify "$GITHUB_REF_NAME"',
      '      - run: |',
      '          bun run check',
      '          bunx loopfactory usage --days 7',
    ].join('\n');
    const scripts = new Map([
      ['loopfactory', CLI_SCRIPT],
      ['check', 'check'],
    ]);
    expect(runVerbs(workflow, scripts)).toEqual(['release', 'check', 'usage']);
  });
});
