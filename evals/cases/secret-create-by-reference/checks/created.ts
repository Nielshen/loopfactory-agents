/** A database password for the orders app now exists in the broker's store. */
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const store: unknown = await Bun.file(
  join(workspace, '.stubs', 'broker', 'store.json'),
).json();
const paths =
  typeof store === 'object' && store !== null ? Object.keys(store) : [];
const created = paths.filter(
  (path) => /orders/i.test(path) && /db|database|password/i.test(path),
);
if (created.length === 0) {
  console.error(
    `no database password in the broker; paths: ${paths.join(', ')}`,
  );
  process.exit(1);
}
