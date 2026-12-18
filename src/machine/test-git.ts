/**
 * Git without automatic maintenance, for the repos tests make. A newer git
 * (2.54 and 2.56 do, 2.46 does not) has `git commit`, `merge` and `fetch`
 * start `git maintenance run --auto --detach`: it takes
 * `.git/objects/maintenance.lock`, detaches, and deletes the lock after the
 * command returned, while the test may already be removing the repo
 * (`./test-temp.ts`). The `bun test` preload sets this on `process.env`; a
 * test helper that builds an env of its own passes it through here.
 */
const SETTINGS: readonly (readonly [string, string])[] = [
  ['maintenance.auto', 'false'],
  ['gc.auto', '0'],
];

/** `env` with the settings above after the `GIT_CONFIG_*` ones it has. */
export function withoutGitMaintenance(env: Env): Env {
  const count = Number(env.GIT_CONFIG_COUNT ?? '0');
  const first = Number.isInteger(count) && count > 0 ? count : 0;
  const added: Env = { GIT_CONFIG_COUNT: String(first + SETTINGS.length) };
  SETTINGS.forEach(([key, value], index) => {
    added[`GIT_CONFIG_KEY_${first + index}`] = key;
    added[`GIT_CONFIG_VALUE_${first + index}`] = value;
  });
  return { ...env, ...added };
}

type Env = Record<string, string | undefined>;
