import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { checkDocs } from './docs.ts';

const FIXTURES = fileURLToPath(
  new URL('../remark-okf/fixtures/', import.meta.url),
);

async function lint(fixture: string): Promise<string[]> {
  const result = await checkDocs(`${FIXTURES}${fixture}`);
  return result.findings.map(
    (finding) => `${finding.file ?? ''}: ${finding.message}`,
  );
}

function expectOnly(found: readonly string[], pattern: RegExp): void {
  expect(found).toHaveLength(1);
  expect(found.join('\n')).toMatch(pattern);
}

describe('checkDocs', () => {
  test('passes a complete bundle', async () => {
    expect(await lint('valid')).toEqual([]);
  });

  test('fails a doc with no frontmatter at all', async () => {
    expectOnly(
      await lint('no-frontmatter'),
      /^docs\/a\.md: .*okf-type.*frontmatter/,
    );
  });

  test('fails a doc with an empty type', async () => {
    expectOnly(await lint('empty-type'), /^docs\/a\.md: .*okf-type.*type/);
  });

  test('fails a doc whose frontmatter does not parse', async () => {
    expectOnly(await lint('bad-yaml'), /^docs\/a\.md: .*okf-type.*parse/);
  });

  test('fails an index.md with frontmatter below the bundle root', async () => {
    expectOnly(
      await lint('index-frontmatter'),
      /^docs\/sub\/index\.md: .*okf-index/,
    );
  });

  test('fails a root index.md whose frontmatter holds more than okf_version', async () => {
    expectOnly(
      await lint('root-index-extra'),
      /^docs\/index\.md: .*okf_version/,
    );
  });

  test('fails a directory without an index.md', async () => {
    expect((await lint('missing-index')).join('\n')).toMatch(
      /^docs\/sub\/b\.md: .*okf-index.*no index\.md/m,
    );
  });

  test('fails an index.md that does not list a file of its directory', async () => {
    const found = await lint('incomplete-index');
    expect(found.join('\n')).toMatch(/^docs\/index\.md: .*b\.md/m);
    expect(found.join('\n')).toMatch(/^docs\/b\.md: .*not listed/m);
  });

  test('fails an index.md that does not list a subdirectory', async () => {
    const found = await lint('unlisted-dir');
    expect(found.join('\n')).toMatch(/^docs\/index\.md: .*sub\//m);
  });

  test('fails dead relative links to a file and to a heading', async () => {
    const found = await lint('dead-link');
    expect(found).toHaveLength(2);
    expect(found.join('\n')).toContain('missing.md');
    expect(found.join('\n')).toContain('nowhere');
  });

  test('fails a link that starts with a slash', async () => {
    expect((await lint('absolute-link')).join('\n')).toMatch(
      /^docs\/a\.md: .*okf-index.*relative/m,
    );
  });

  test('fails log.md headings that are not dates', async () => {
    expect(await lint('bad-log')).toHaveLength(2);
  });

  test('skips a repo without docs', async () => {
    const result = await checkDocs(`${FIXTURES}does-not-exist`);
    expect(result.findings).toEqual([]);
    expect(result.notices).toEqual(['no docs/: skipped']);
  });
});
