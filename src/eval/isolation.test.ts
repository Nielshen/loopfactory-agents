import { describe, expect, test } from 'bun:test';
import { DENIED_READS, fixtureEnv, runnerEnv } from './isolation.ts';

const shell = {
  PATH: '/usr/bin',
  HOME: '/srv/example',
  USER: 'm',
  GH_TOKEN: 'secret-gh',
  AWS_SECRET_ACCESS_KEY: 'secret-aws',
  ANTHROPIC_API_KEY: 'key-for-billing',
  PROMPTFOO_SHARE_URL: 'elsewhere',
};

describe('runnerEnv', () => {
  test('passes only the allowlist and switches telemetry off', () => {
    const env = runnerEnv(shell, { PROMPTFOO_CONFIG_DIR: '/run/pf' });
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.PROMPTFOO_SHARE_URL).toBeUndefined();
    expect(env).toMatchObject({
      PATH: '/usr/bin',
      HOME: '/srv/example',
      ANTHROPIC_API_KEY: 'key-for-billing',
      PROMPTFOO_DISABLE_TELEMETRY: '1',
      PROMPTFOO_DISABLE_SHARING: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
      LOOPFACTORY_MACHINE_GUARD: 'off',
      LOOPFACTORY_EVAL: '1',
      LOOPFACTORY_AGENT: '1',
      PROMPTFOO_CONFIG_DIR: '/run/pf',
    });
  });
});

describe('fixtureEnv', () => {
  test('gives fixture.sh a fixture identity and no keys', () => {
    const env = fixtureEnv(shell);
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.GIT_AUTHOR_EMAIL).toBe('fixture@example.invalid');
    expect(env.GIT_CONFIG_GLOBAL).toBe('/dev/null');
  });
});

describe('DENIED_READS', () => {
  test('covers the usual secret locations in the home folder', () => {
    for (const path of ['~/.ssh', '~/.aws', '~/.config', '~/.claude'])
      expect(DENIED_READS).toContain(path);
  });
});
