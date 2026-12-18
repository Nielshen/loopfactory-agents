import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CLI_SCRIPT, VERBS, cliVerbs } from './cli-verbs.ts';

describe('cliVerbs', () => {
  test('finds the verbs of every form', () => {
    expect(cliVerbs('loopfactory check')).toEqual(['check']);
    expect(cliVerbs('bunx loopfactory eval red')).toEqual(['eval']);
    expect(cliVerbs('npx loopfactory@0.1.0 usage --days 7')).toEqual(['usage']);
    expect(cliVerbs('bunx @nielshen/loopfactory@0.1.0 stubs')).toEqual([
      'stubs',
    ]);
    expect(cliVerbs('bunx @nielshen/loopfactory check')).toEqual(['check']);
    expect(cliVerbs('bun bin/loopfactory step-down-fix a.ts')).toEqual([
      'step-down-fix',
    ]);
    expect(cliVerbs('bun /home/user/lf/bin/loopfactory moved-only')).toEqual([
      'moved-only',
    ]);
    expect(
      cliVerbs('git add . && loopfactory check; loopfactory usage | head'),
    ).toEqual(['check', 'usage']);
  });

  test('looks past command prefixes and their options', () => {
    expect(cliVerbs('CI=1 env FOO=bar loopfactory rulesets --check')).toEqual([
      'rulesets',
    ]);
    expect(cliVerbs('nice -n 10 loopfactory check')).toEqual(['check']);
    expect(cliVerbs('nice -5 time loopfactory usage')).toEqual(['usage']);
    expect(cliVerbs('env -u HOME loopfactory eval')).toEqual(['eval']);
  });

  test('looks past bun options', () => {
    const scripts = new Map([['check', 'check']]);
    expect(cliVerbs('bun --cwd /home/user/lf bin/loopfactory check')).toEqual([
      'check',
    ]);
    expect(cliVerbs('bun --cwd=app run check', scripts)).toEqual(['check']);
    expect(cliVerbs('bun run --silent check', scripts)).toEqual(['check']);
    expect(cliVerbs('bun --cwd app run --cwd app check', scripts)).toEqual([
      'check',
    ]);
  });

  test('maps a script through the given scripts', () => {
    const scripts = new Map([['check', 'check']]);
    expect(cliVerbs('bun run check', scripts)).toEqual(['check']);
    expect(cliVerbs('bun run lint', scripts)).toEqual([]);
    expect(cliVerbs('bun run check')).toEqual([]);
  });

  test('reads the verb after a script that runs the bare CLI', () => {
    const scripts = new Map([['loopfactory', CLI_SCRIPT]]);
    expect(cliVerbs('bun run loopfactory release verify', scripts)).toEqual([
      'release',
    ]);
    expect(cliVerbs('bun run --silent loopfactory handoff', scripts)).toEqual([
      'handoff',
    ]);
    expect(cliVerbs('bun run loopfactory --help', scripts)).toEqual([]);
    expect(cliVerbs('bun run loopfactory', scripts)).toEqual([]);
  });

  test('skips heredoc bodies and quoted strings', () => {
    const heredoc = [
      "git commit -F - <<'EOF' && loopfactory usage",
      'loopfactory check',
      'bun run check',
      'EOF',
      'loopfactory eval',
    ].join('\n');
    expect(cliVerbs(heredoc, new Map([['check', 'check']]))).toEqual([
      'usage',
      'eval',
    ]);
    expect(cliVerbs('cat <<-END\n  loopfactory check\n  END')).toEqual([]);
    expect(cliVerbs('git commit -m "first line\nloopfactory check"')).toEqual(
      [],
    );
    expect(cliVerbs("echo 'a;\nloopfactory check'")).toEqual([]);
  });

  test('counts only known verbs, never a word from text', () => {
    expect(cliVerbs('echo done\nloopfactory is a harness')).toEqual([]);
    expect(cliVerbs('grep loopfactory README.md')).toEqual([]);
  });

  test('knows every verb that src/cli.ts dispatches', async () => {
    const cli = await readFile(join(import.meta.dir, '..', 'cli.ts'), 'utf8');
    const dispatched = [...cli.matchAll(/verb === '([a-z-]+)'/g)].map(
      (match) => match[1] ?? '',
    );
    expect(dispatched.length).toBeGreaterThan(0);
    for (const verb of dispatched) expect(VERBS.has(verb)).toBe(true);
  });
});
