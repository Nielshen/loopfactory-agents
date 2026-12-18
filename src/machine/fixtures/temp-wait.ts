// A test that waits until it is stopped; `../test-temp.test.ts` interrupts it.
import { test } from 'bun:test';

test('waits', async () => {
  await Bun.sleep(60_000);
}, 120_000);
