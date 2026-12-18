import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { harnessFacts } from './harness-facts.ts';
import { kitPin, withKitTemplate } from './kit-template.ts';
import type { KitPin } from './kit-template.ts';
import { project, shape } from './shape.ts';
import { renderProject } from './stubs.ts';

const PIN: KitPin = {
  repository: 'octo/kit',
  path: 'templates/wasm-app',
  name: 'wasm-app',
  version: 'unreleased',
  commit: 'a'.repeat(40),
};

async function shaped(app: string): Promise<Map<string, string>> {
  const entry = project(app, shape('rust-wasm'));
  return renderProject(
    {
      app,
      product: {
        summary: 'An app',
        domain: 'testing',
        dataBoundary: 'public',
        owner: 'octo',
      },
      projects: [entry],
      sha: '0'.repeat(40),
      harness: await harnessFacts(),
    },
    entry,
  );
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

describe('the kit template over the shape', () => {
  test('the shape pins its template at a full commit', async () => {
    const pin = await kitPin('rust-wasm');
    expect(pin).toMatchObject({ path: 'templates/wasm-app', name: 'wasm-app' });
    expect(pin?.commit).toMatch(/^[0-9a-f]{40}$/u);
    expect(await kitPin('bun-web')).toBeUndefined();
  });

  test('the template supplies the app under the new name; the shape its configs; kit.lock hashes what was copied', async () => {
    const template = await shaped('wasm-app');
    template.delete('src/assets.rs');
    template.delete('web/oxlint.config.ts');
    template.set('src/lib.rs', '//! wasm-app, from the template.\n');
    template.set(
      'deny.toml',
      (template.get('deny.toml') ?? '').replace(
        '\n]\n# product: accepted duplicates',
        '\n  { crate = "wstd", reason = "refused by the kit" },\n]\n# product: accepted duplicates',
      ),
    );
    template.set(
      'clippy.toml',
      (template.get('clippy.toml') ?? '').replace(
        'too-many-lines-threshold = 60',
        'too-many-lines-threshold = 90',
      ),
    );
    template.set('build.rs', 'fn main() {}\n');
    const own = await shaped('greeter');
    const { files, notes } = withKitTemplate({
      shape: 'rust-wasm',
      app: 'greeter',
      pin: PIN,
      shaped: own,
      template,
    });
    expect(files.get('src/lib.rs')).toBe('//! greeter, from the template.\n');
    expect(files.get('Cargo.toml')).toContain('package = "greeter-api"');
    expect(files.has('src/assets.rs')).toBe(false);
    expect(files.get('web/oxlint.config.ts')).toBe(
      own.get('web/oxlint.config.ts'),
    );
    expect(files.get('deny.toml')).toContain('"wstd"');
    expect(files.get('clippy.toml')).toBe(own.get('clippy.toml'));
    expect(files.get('build.rs')).toBe(own.get('build.rs'));
    expect(notes).toEqual([
      "clippy.toml: the template's copy differs from the shape's; the shape's is used",
      "build.rs: the template's copy differs from the shape's; the shape's is used",
    ]);
    const lock = JSON.parse(files.get('kit.lock') ?? '{}') as {
      files: Record<string, string>;
    };
    expect(lock).toMatchObject({
      template: 'wasm-app',
      version: 'unreleased',
      commit: PIN.commit,
    });
    expect(lock.files['src/lib.rs']).toBe(sha(files.get('src/lib.rs') ?? ''));
    expect(lock.files['deny.toml']).toBe(sha(files.get('deny.toml') ?? ''));
    expect(Object.keys(lock.files)).not.toContain('clippy.toml');
    expect(Object.keys(lock.files)).not.toContain('web/oxlint.config.ts');
  });

  test('a template without a build script gets none; a missing member config comes from the shape', async () => {
    const template = await shaped('wasm-app');
    template.delete('build.rs');
    template.delete('crates/kit/clippy.toml');
    const { files, notes } = withKitTemplate({
      shape: 'rust-wasm',
      app: 'greeter',
      pin: PIN,
      shaped: await shaped('greeter'),
      template,
    });
    expect(files.has('build.rs')).toBe(false);
    expect(files.has('crates/kit/clippy.toml')).toBe(true);
    expect(notes).toEqual([]);
  });
});
