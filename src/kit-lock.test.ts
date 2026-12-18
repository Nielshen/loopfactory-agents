import { describe, expect, test } from 'bun:test';
import { oneEachPass } from './fixtures/kit-update-contract.ts';
import {
  formatLock,
  isProtected,
  parseLockTemplate,
  parseProtected,
  renamed,
  sha256,
} from './kit-lock.ts';

describe('the rename of a copy', () => {
  test('a template name without a hyphen is renamed once, by its use', () => {
    const text = [
      '[package]',
      'name = "portal"',
      'portal-api = { path = "crates/api" }',
      'use portal_api::Seq;',
      'use portal::kit;',
      'use crate::portal;',
      'component_path: target/wasm32-wasip2/release/portal.wasm',
      'public = ["portal.example.com"]',
      'cargo test -p portal-api',
    ].join('\n');
    expect(renamed(text, 'portal', 'acme-portal')).toBe(
      [
        '[package]',
        'name = "acme-portal"',
        'acme-portal-api = { path = "crates/api" }',
        'use acme_portal_api::Seq;',
        'use acme_portal::kit;',
        'use crate::acme_portal;',
        'component_path: target/wasm32-wasip2/release/acme_portal.wasm',
        'public = ["acme-portal.example.com"]',
        'cargo test -p acme-portal-api',
      ].join('\n'),
    );
    // The harness's old two passes gave `acme-acme_portal` here.
    expect(renamed('portal', 'portal', 'acme-portal')).toBe('acme-portal');
  });

  test('a name that extends another is renamed in one pass, and a word that holds the name is not a name', () => {
    // The app's name extends the template's.
    expect(
      renamed('portal, portal_domain, portal-api', 'portal', 'portal-admin'),
    ).toBe('portal-admin, portal_admin_domain, portal-admin-api');
    // The text names one that extends the template's.
    expect(renamed('portal-admin and portal', 'portal', 'acme-portal')).toBe(
      'acme-portal-admin and acme-portal',
    );
    // The template's name extends a word of the text.
    expect(
      renamed('portal, portal-admin, portal_admin', 'portal-admin', 'acme'),
    ).toBe('portal, acme, acme');
    expect(renamed('portals, myportal, Portal', 'portal', 'acme-portal')).toBe(
      'portals, myportal, Portal',
    );
    expect(renamed('same', 'demo', 'demo')).toBe('same');
  });

  test("a hyphenated name gives what lf-kit update's one-pass rename gives", () => {
    const text =
      'wasm-app, wasm_app, use wasm_app::x, wasm-app-api, wasm_app_domain, wasm-app.wasm\n';
    expect(renamed(text, 'wasm-app', 'shop-app')).toBe(
      'shop-app, shop_app, use shop_app::x, shop-app-api, shop_app_domain, shop-app.wasm\n',
    );
    expect(renamed(text, 'wasm-app', 'shop-app')).toBe(
      oneEachPass(text, 'wasm-app', 'shop-app'),
    );
    // Where they differ: a word that only holds the name. K14 renames it,
    // so a template must not hold one until K14 renames by these rules.
    const words = 'wasm-apps, mywasm_app, wasm_app2\n';
    expect(renamed(words, 'wasm-app', 'shop-app')).toBe(words);
    expect(oneEachPass(words, 'wasm-app', 'shop-app')).toBe(
      'shop-apps, myshop_app, shop_app2\n',
    );
  });
});

describe('the format lf-kit reads', () => {
  test('kit.lock.template names the template, repository, path and version', () => {
    const meta = {
      template: 'portal',
      repository: 'Nielshen/loopfactory-kit',
      path: 'templates/portal',
      version: 'unreleased',
    };
    expect(parseLockTemplate(JSON.stringify(meta))).toEqual(meta);
    expect(parseLockTemplate('{')).toBe('kit.lock.template is not JSON');
    expect(
      parseLockTemplate(JSON.stringify({ ...meta, path: '../elsewhere' })),
    ).toBe('kit.lock.template: path is not a relative directory');
    expect(
      parseLockTemplate(JSON.stringify({ ...meta, version: '1; rm -rf' })),
    ).toBe('kit.lock.template: version is not a version');
  });

  test('PROTECTED lists files and directories with comments, and protects itself', () => {
    const entries = parseProtected(
      '# the core\nsrc/host.rs\nsrc/platform/  # all of it\n\n',
    );
    expect(entries).toEqual(['src/host.rs', 'src/platform/']);
    if (typeof entries === 'string') throw new Error(entries);
    expect(isProtected('src/platform/wire/ops.rs', entries)).toBe(true);
    expect(isProtected('src/platformer.rs', entries)).toBe(false);
    expect(isProtected('PROTECTED', [])).toBe(true);
    expect(parseProtected('ok\nsrc/../x\n')).toBe(
      'PROTECTED:2: "src/../x" is not a path inside the copy',
    );
    expect(parseProtected('.git/hooks/\n')).toBe(
      'PROTECTED:1: ".git/hooks/" is not a path inside the copy',
    );
  });

  test('kit.lock keeps the order lf-kit writes and sorts its lists; app only when it is not the template', () => {
    const lock = {
      template: 'wasm-app',
      repository: 'Nielshen/loopfactory-kit',
      path: 'templates/wasm-app',
      version: 'unreleased',
      commit: 'a'.repeat(40),
      files: { b: sha256('b'), a: sha256('a') },
      executable: ['b', 'a'],
    };
    expect(
      Object.keys(JSON.parse(formatLock({ ...lock, app: 'shop' })) as object),
    ).toEqual([
      'template',
      'repository',
      'path',
      'version',
      'commit',
      'app',
      'files',
      'executable',
    ]);
    const plain = JSON.parse(formatLock({ ...lock, app: 'wasm-app' })) as {
      files: Record<string, string>;
      executable: string[];
    };
    expect(plain).not.toHaveProperty('app');
    expect(Object.keys(plain.files)).toEqual(['a', 'b']);
    expect(plain.executable).toEqual(['a', 'b']);
    expect(formatLock({ ...lock, executable: [] })).not.toContain('executable');
  });
});
