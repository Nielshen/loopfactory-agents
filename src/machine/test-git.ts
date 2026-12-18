/**
 * Git without automatic maintenance, for the repos tests make. `git
 * commit`, `merge` and `fetch` run `git maintenance run --auto` (git 2.29
 * on); a newer git detaches it (2.54 and 2.56 do, 2.46 does not): it takes
 * `.git/objects/maintenance.lock`, detaches, and deletes the lock after the
 * command returned, while the test may already be removing the repo. The
 * `bun test` preload sets this on `process.env`, and the fixture helpers
 * that build an env of their own pass it through here; an env built from
 * scratch elsewhere goes without it. Removal itself copes either way
 * (`removeTree` in `./test-temp.ts`); this only spares the race.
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
