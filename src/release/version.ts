/**
 * The release version (docs/plan/open-source.md, section 13): a tag `vX.Y.Z`,
 * the `version` of `.claude-plugin/plugin.json` and that of `package.json`
 * (the package published to GitHub Packages) agree. `release prepare`
 * changes that one field and nothing else in each file.
 */
import { join } from 'node:path';
import { isRecord } from '../check/shared.ts';
import { MANIFEST } from '../eval/targets.ts';

/** The files that carry the release version. */
export const VERSIONED_FILES: readonly string[] = [MANIFEST, 'package.json'];
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const VERSION_FIELD = /("version"\s*:\s*)"[^"\n]*"/g;

/** The version a release tag names: `v0.1.0` gives `0.1.0`. */
export function versionOfTag(tag: string): string | undefined {
  return tag.startsWith('v') ? parseVersion(tag) : undefined;
}

/** `0.1.0` or `v0.1.0` as `0.1.0`; `undefined` for anything else. */
export function parseVersion(input: string): string | undefined {
  const bare = input.startsWith('v') ? input.slice(1) : input;
  return VERSION.test(bare) ? bare : undefined;
}

export function tagOf(version: string): string {
  return `v${version}`;
}

/** A versioned file's parsed content; throws when it is missing or not JSON. */
export async function readManifest(
  root: string,
  path: string = MANIFEST,
): Promise<Record<string, unknown>> {
  const file = Bun.file(join(root, path));
  if (!(await file.exists())) throw new Error(`${path} is missing`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new Error(`${path} is not JSON`);
  }
  if (!isRecord(parsed)) throw new Error(`${path} is not an object`);
  return parsed;
}

/**
 * The manifest text with its top-level `version` set to `version`, every
 * other byte kept. Throws unless the text has exactly one `version` field
 * and the result differs from the input in that field alone.
 */
export function bumpManifest(
  text: string,
  version: string,
  path: string = MANIFEST,
): string {
  const fields = [...text.matchAll(VERSION_FIELD)];
  if (fields.length !== 1)
    throw new Error(
      `${path} must hold exactly one "version" field, found ${fields.length}`,
    );
  const bumped = text.replace(
    VERSION_FIELD,
    (_match, key: string) => `${key}"${version}"`,
  );
  const before: unknown = JSON.parse(text);
  const after: unknown = JSON.parse(bumped);
  if (
    !isRecord(before) ||
    !isRecord(after) ||
    after.version !== version ||
    JSON.stringify({ ...before, version }) !== JSON.stringify(after)
  )
    throw new Error(`${path}: "version" is not a top-level field`);
  return bumped;
}
