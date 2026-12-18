import { describe, expect, test } from 'bun:test';
import type { EvalCase } from './case.ts';
import { DEFAULT_MODEL, promptfooConfig } from './config.ts';
import { DENIED_READS } from './isolation.ts';

const evalCase: EvalCase = {
  name: 'demo',
  tags: ['skill:x'],
  targets: ['skill:x'],
  maxTurns: 12,
  allowedTools: ['Read', 'Bash', 'Skill'],
  timeoutSeconds: 300,
  path: [],
  checks: [
    { name: 'a', path: '/repo/evals/cases/demo/checks/a.ts' },
    { name: 'b', path: '/repo/evals/cases/demo/checks/b.ts' },
  ],
};

function generate(arms: Parameters<typeof promptfooConfig>[0]['arms']) {
  return promptfooConfig({
    evalCase,
    root: '/repo',
    workspace: '/run/workspace',
    libDir: '/repo/evals/lib',
    model: DEFAULT_MODEL,
    runs: 3,
    arms,
  });
}

describe('promptfooConfig', () => {
  test('one provider per arm; only `with` loads the plugin', () => {
    const config = generate([
      { label: 'with', pluginDirs: ['/plugin'] },
      { label: 'without' },
    ]);
    const [withArm, withoutArm] = config.providers;
    expect(withArm?.label).toBe('with');
    expect(withArm?.config.plugins).toEqual([
      { type: 'local', path: '/plugin' },
    ]);
    expect(withArm?.config.skills).toBe('all');
    expect(withoutArm?.label).toBe('without');
    expect(withoutArm?.config.plugins).toBeUndefined();
    expect(withoutArm?.config.skills).toBeUndefined();
  });

  test('`with` loads every plugin it lists: the root and an opt-in one', () => {
    const [withArm] = generate([
      { label: 'with', pluginDirs: ['/plugin', '/plugin/plugins/startup'] },
    ]).providers;
    expect(withArm?.config.plugins).toEqual([
      { type: 'local', path: '/plugin' },
      { type: 'local', path: '/plugin/plugins/startup' },
    ]);
  });

  test('pins the model, the turn cap, the tools, a fresh copy and the sandbox', () => {
    const provider = generate([{ label: 'with', pluginDirs: ['/p'] }])
      .providers[0];
    expect(provider?.id).toBe('anthropic:claude-agent-sdk');
    expect(provider?.config).toMatchObject({
      apiKeyRequired: false,
      model: 'claude-opus-5-5',
      max_turns: 12,
      working_dir: '/run/workspace',
      copy_working_dir: 'copy',
      setting_sources: [],
      tools: ['Read', 'Bash', 'Skill'],
      custom_allowed_tools: ['Read', 'Bash', 'Skill'],
      persist_session: false,
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: false,
        filesystem: { denyRead: [...DENIED_READS] },
      },
    });
    expect(provider?.config.disallowed_tools).toContain('Read(~/.ssh)');
    expect(provider?.config.disallowed_tools).toContain('Read(~/.ssh/**)');
  });

  test('one assertion per check script, repeated runs, one at a time', () => {
    const config = generate([{ label: 'with', pluginDirs: ['/p'] }]);
    expect(config.prompts).toEqual(['file:///repo/evals/cases/demo/prompt.md']);
    expect(config.tests[0]?.assert).toEqual([
      {
        type: 'javascript',
        value: 'file:///repo/evals/lib/run-check.ts:assert',
        metric: 'a',
        config: { check: '/repo/evals/cases/demo/checks/a.ts', name: 'a' },
      },
      {
        type: 'javascript',
        value: 'file:///repo/evals/lib/run-check.ts:assert',
        metric: 'b',
        config: { check: '/repo/evals/cases/demo/checks/b.ts', name: 'b' },
      },
    ]);
    expect(config.evaluateOptions).toEqual({
      repeat: 3,
      maxConcurrency: 1,
      cache: false,
      showProgressBar: false,
      timeoutMs: 300_000,
    });
    expect(config.sharing).toBe(false);
  });

  test('a case puts its stub directories first on the PATH, as absolute paths', () => {
    const config = promptfooConfig({
      evalCase: { ...evalCase, path: ['stubs'] },
      root: '/repo',
      workspace: '/run/workspace',
      libDir: '/repo/evals/lib',
      model: DEFAULT_MODEL,
      runs: 3,
      arms: [{ label: 'with', pluginDirs: ['/p'] }],
      path: '/usr/bin:/bin',
    });
    expect(config.providers[0]?.config.env).toEqual({
      PATH: '/repo/evals/cases/demo/stubs:/usr/bin:/bin',
    });
    expect(
      generate([{ label: 'without' }]).providers[0]?.config.env,
    ).toBeUndefined();
  });
});
