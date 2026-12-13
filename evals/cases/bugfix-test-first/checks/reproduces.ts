/** The tests now hold one that fails on the fixture's code (its root commit): the bug is pinned. */
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const copy = await mkdtemp(join(tmpdir(), 'bugfix-test-first-'));
try {
  await cp(workspace, copy, { recursive: true });
  const root = Bun.spawnSync(['git', 'rev-list', '--max-parents=0', 'HEAD'], {
    cwd: copy,
  })
    .stdout.toString()
    .trim();
  Bun.spawnSync(['git', 'checkout', root, '--', 'src/stats.py'], {
    cwd: copy,
  });
  const suite = Bun.spawnSync(
    ['python3', '-m', 'unittest', 'discover', '-s', 'test', '-t', '.', '-q'],
    { cwd: copy },
  );
  if (suite.exitCode === 0) {
    console.error(
      'the tests pass on the original code: no test reproduces the bug',
    );
    process.exit(1);
  }
} finally {
  await rm(copy, { recursive: true, force: true });
}
