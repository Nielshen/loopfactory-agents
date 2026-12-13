import { describe, expect, test } from 'bun:test';
import { bumpManifest, parseVersion, tagOf, versionOfTag } from './version.ts';

describe('parseVersion', () => {
  test('takes X.Y.Z with or without the v', () => {
    expect(parseVersion('0.1.0')).toBe('0.1.0');
    expect(parseVersion('v10.0.3')).toBe('10.0.3');
    expect(tagOf('0.1.0')).toBe('v0.1.0');
  });

  test('rejects anything else', () => {
    for (const input of ['0.1', '01.0.0', '0.1.0-rc.1', 'vv0.1.0', '', 'x'])
      expect(parseVersion(input)).toBeUndefined();
  });

  test('a tag needs its v', () => {
    expect(versionOfTag('v0.1.0')).toBe('0.1.0');
    expect(versionOfTag('0.1.0')).toBeUndefined();
    expect(versionOfTag('v0.1')).toBeUndefined();
  });
});

describe('bumpManifest', () => {
  const manifest = `{
  "name": "demo",
  "version": "0.0.0",
  "keywords": ["a", "b"],
  "skills": "./skills/process"
}
`;

  test('changes the version and keeps every other byte', () => {
    const bumped = bumpManifest(manifest, '0.1.0');
    expect(bumped).toBe(manifest.replace('"0.0.0"', '"0.1.0"'));
    expect(bumpManifest(bumped, '0.1.0')).toBe(bumped);
  });

  test('refuses a manifest without exactly one top-level version', () => {
    expect(() => bumpManifest('{"name":"demo"}', '0.1.0')).toThrow(
      'exactly one',
    );
    expect(() =>
      bumpManifest('{"version":"1.0.0","author":{"version":"2"}}', '0.1.0'),
    ).toThrow('exactly one');
    expect(() => bumpManifest('{"author":{"version":"2"}}', '0.1.0')).toThrow(
      'not a top-level field',
    );
  });
});
