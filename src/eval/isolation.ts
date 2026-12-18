/**
 * What a live eval run may see of the maintainer's machine (docs/plan/evals.md, sections
 * 9.6 and 14). The runner process, and through it Claude Code and every
 * `Bash` call of the agent, gets only an allowlisted environment, so tokens
 * and cloud keys in the maintainer's shell never reach a run. The sandbox
 * and `Read` deny the usual secret locations in the home folder.
 */

/** Variables passed through when set: the basics, and the API key for billing by key. */
const PASSED = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TZ',
  'ANTHROPIC_API_KEY',
  'CLAUDE_CONFIG_DIR',
];

/**
 * promptfoo without telemetry, update check, sharing or remote generation,
 * prompts kept verbatim; Claude Code without telemetry or error reports;
 * the plugin's machine guard silent, so the load of the machine that runs
 * the evals never reaches a run, and without its notice (ADR 0015).
 */
const FIXED: Readonly<Record<string, string>> = {
  PROMPTFOO_DISABLE_TELEMETRY: '1',
  PROMPTFOO_DISABLE_UPDATE: '1',
  PROMPTFOO_DISABLE_SHARING: '1',
  PROMPTFOO_DISABLE_REMOTE_GENERATION: 'true',
  PROMPTFOO_SELF_HOSTED: '1',
  PROMPTFOO_DISABLE_TEMPLATING: 'true',
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  LOOPFACTORY_MACHINE_GUARD: 'off',
  LOOPFACTORY_EVAL: '1',
  // An agent's `check` lints at `error` whatever the repo says (effectiveLint).
  LOOPFACTORY_AGENT: '1',
};

/** Home-relative secret locations no run may read, with `Bash` or `Read`. */
export const DENIED_READS: readonly string[] = [
  '~/.ssh',
  '~/.aws',
  '~/.gnupg',
  '~/.config',
  '~/.netrc',
  '~/.docker',
  '~/.kube',
  '~/.npmrc',
  '~/.git-credentials',
  '~/Library/Keychains',
  '~/.claude',
  '~/.claude.json',
];

/** The runner's environment: the allowlist from `env`, the fixed switches, and `extra`. */
export function runnerEnv(
  env: Readonly<Record<string, string | undefined>>,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const passed: Record<string, string> = {};
  for (const key of PASSED) {
    const value = env[key];
    if (value !== undefined && value !== '') passed[key] = value;
  }
  return { ...passed, ...FIXED, ...extra };
}

/** The git identity and isolation `fixture.sh` runs with, beside the allowlist. */
export function fixtureEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const passed: Record<string, string> = {};
  for (const key of PASSED) {
    const value = env[key];
    if (value !== undefined && value !== '' && key !== 'ANTHROPIC_API_KEY')
      passed[key] = value;
  }
  return {
    ...passed,
    GIT_AUTHOR_NAME: 'fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
}
