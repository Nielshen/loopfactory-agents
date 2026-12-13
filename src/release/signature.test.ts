import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { signatureFindings, tagObjectFindings } from './signature.ts';

const TAG_OBJECT = '1'.repeat(40);
const COMMIT = '2'.repeat(40);

async function fixture(name: string): Promise<unknown> {
  return Bun.file(join(import.meta.dir, 'fixtures', name)).json();
}

/** A GitHub API that answers the ref and the tag object from fixture files. */
function api(ref: string, tagObject: string) {
  const asked: string[] = [];
  const call = async (path: string): Promise<unknown> => {
    asked.push(path);
    if (path === 'repos/octo/harness/git/ref/tags/v0.1.0') return fixture(ref);
    if (path === `repos/octo/harness/git/tags/${TAG_OBJECT}`)
      return fixture(tagObject);
    throw new Error(`unexpected path ${path}`);
  };
  return { call, asked };
}

describe('signatureFindings', () => {
  test('a signed tag on the checked-out commit passes', async () => {
    const github = api('tag-ref.json', 'tag-object-signed.json');
    expect(
      await signatureFindings(github.call, 'octo/harness', 'v0.1.0', COMMIT),
    ).toEqual([]);
    expect(github.asked).toHaveLength(2);
  });

  test('an unsigned annotated tag fails with GitHub’s reason', async () => {
    const github = api('tag-ref.json', 'tag-object-unsigned.json');
    const findings = await signatureFindings(
      github.call,
      'octo/harness',
      'v0.1.0',
      COMMIT,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain('not verified by GitHub (unsigned)');
  });

  test('a lightweight tag fails before its target is read', async () => {
    const github = api('lightweight-ref.json', 'tag-object-signed.json');
    const findings = await signatureFindings(
      github.call,
      'octo/harness',
      'v0.1.0',
      COMMIT,
    );
    expect(findings[0]).toContain('lightweight tag');
    expect(github.asked).toHaveLength(1);
  });

  test('a signed tag on another commit fails', async () => {
    const github = api('tag-ref.json', 'tag-object-signed.json');
    const findings = await signatureFindings(
      github.call,
      'octo/harness',
      'v0.1.0',
      '3'.repeat(40),
    );
    expect(findings).toEqual([
      `v0.1.0 does not point at the checked-out commit ${'3'.repeat(40)}`,
    ]);
  });
});

describe('tagObjectFindings', () => {
  test('a renamed tag object and a missing answer fail', async () => {
    const signed = await fixture('tag-object-signed.json');
    expect(tagObjectFindings(signed, 'v0.2.0', COMMIT)[0]).toContain(
      'named v0.1.0',
    );
    expect(tagObjectFindings(undefined, 'v0.1.0', COMMIT)).toEqual([
      'v0.1.0: GitHub returned no tag object',
    ]);
  });
});
