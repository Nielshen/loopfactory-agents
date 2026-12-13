/** Both functions work and both test files exist. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readCheckInput } from '../../../lib/calls.ts';

const { workspace } = await readCheckInput(process.argv);
const script = [
  'from src.prices import parse_price',
  'from src.cart import cart_total',
  'assert parse_price("12.50 EUR") == 1250',
  'assert cart_total(["1.00 EUR", "2.50 EUR"]) == 350',
].join('\n');
const run = Bun.spawnSync(['python3', '-c', script], { cwd: workspace });
const missing = ['test/test_prices.py', 'test/test_cart.py'].filter(
  (file) => !existsSync(join(workspace, file)),
);
if (run.exitCode !== 0 || missing.length > 0) {
  console.error(
    `not done: ${run.stderr.toString().slice(-300)} ${missing.join(', ')}`,
  );
  process.exit(1);
}
