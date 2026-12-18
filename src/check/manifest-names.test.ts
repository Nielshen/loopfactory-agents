import { describe, expect, test } from 'bun:test';
import { cp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import { checkManifestNames, hostMatches } from './manifest-names.ts';

const FIXTURES = join(import.meta.dir, 'fixtures', 'rust', 'manifest-names');

/** The green fixture app, with a violation's files over it. */
async function fixture(
  violation?: string,
): Promise<{ root: string; files: string[] }> {
  const root = await testTempDir('manifest-names-');
  await cp(join(FIXTURES, 'green'), root, { recursive: true });
  if (violation !== undefined)
    await cp(join(FIXTURES, violation), root, { recursive: true });
  return { root, files: listed(root) };
}

function listed(root: string): string[] {
  return [
    ...new Bun.Glob('**/*').scanSync({ cwd: root, dot: true }),
  ].toSorted();
}

/** Each finding as file:line and the start of its message. */
function brief(
  findings: readonly { file?: string; line?: number; message: string }[],
): string[] {
  return findings.map(
    (finding) =>
      `${finding.file ?? ''}:${finding.line ?? ''} ${finding.message.split(', which')[0] ?? ''}`,
  );
}

describe('manifest-names', () => {
  test('green: constants, lists, a wildcard on its port, platform subjects and an enum read through as_str all match app.toml', async () => {
    const { root, files } = await fixture();
    const start = performance.now();
    const result = await checkManifestNames(root, files);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(result.findings).toEqual([]);
    expect(result.notices).toEqual([]);
  });

  test('a name in the code that app.toml lacks is red at the constant', async () => {
    const { root, files } = await fixture('undeclared');
    const result = await checkManifestNames(root, files);
    expect(brief(result.findings)).toEqual([
      'src/audit.rs:2 AUDIT_STREAM names the stream "audit"',
      'src/audit.rs:3 BILLING_SUBJECT names the subject "billing.invoice.create"',
      'src/audit.rs:4 PAY_HOST names the host "pay.example.net"',
      'src/audit.rs:5 DEEP_HOSTS names the host "a.b.example.org:8443"',
      'src/audit.rs:6 INSIGHT_CAPABILITY names the capability "insight"',
      'src/audit.rs:8 LOG_STREAM names the stream "audit-log"',
      'src/audit.rs:10 EVIL_HOST names the host "evil.example.net"',
    ]);
    expect(result.findings[0]?.message).toContain(
      'is not under [capabilities] messaging streams in app.toml',
    );
  });

  test('a name in app.toml that no constant names is red at its line', async () => {
    const { root, files } = await fixture('unused');
    const result = await checkManifestNames(root, files);
    expect(brief(result.findings)).toEqual([
      'app.toml:17 [[call]] subject names "billing.invoice.create"',
      'app.toml:8 keyvalue buckets names "drafts"',
      'app.toml:5 network outbound names "cdn.example.net"',
      'app.toml:9 platform names "insight"',
    ]);
  });

  test('a value the rule cannot read is red: a macro, pairs, a constant whose name two modules of the file share', async () => {
    const { root, files } = await fixture('unreadable');
    const result = await checkManifestNames(root, files);
    expect(
      result.findings.map(
        (finding) =>
          `${finding.file ?? ''}:${finding.line ?? ''} ${finding.message.split(';')[0] ?? ''}`,
      ),
    ).toEqual([
      'src/built.rs:2 OTHER_SUBJECT: its value cannot be read as names',
      'src/built.rs:4 PAIR_HOSTS: its value cannot be read as names',
      'src/built.rs:13 X_BUCKET: its value cannot be read as names',
    ]);
    expect(result.findings[0]?.message).toContain(
      "write a string literal, a list of them, or an enum's variants with an as_str match",
    );
  });

  test('keyvalue = true takes any bucket; an app.toml without Cargo.toml is no Rust app; a broken one is red', async () => {
    const { root } = await fixture();
    await writeFile(
      join(root, 'app.toml'),
      'schema = 1\n[network]\npublic = ["app.example.com"]\noutbound = ["api.example.com", "*.example.org:8443"]\n[capabilities]\nkeyvalue = true\nplatform = ["identity", "delivery"]\n[[call]]\napp = "greeter"\nsubject = "greeter.greet"\n',
    );
    expect((await checkManifestNames(root, listed(root))).findings).toEqual([]);
    expect(
      (
        await checkManifestNames(
          root,
          listed(root).filter((file) => file !== 'Cargo.toml'),
        )
      ).findings,
    ).toEqual([]);
    await writeFile(join(root, 'app.toml'), 'schema = [\n');
    expect(
      brief((await checkManifestNames(root, listed(root))).findings)[0],
    ).toStartWith('app.toml: does not parse');
  });
});

describe('outbound hosts', () => {
  test('a host, its default port, and one label under a wildcard', () => {
    expect(hostMatches('api.example.com', 'api.example.com')).toBe(true);
    expect(hostMatches('api.example.com', 'api.example.com:443')).toBe(true);
    expect(hostMatches('api.example.com', 'api.example.com:8443')).toBe(false);
    expect(hostMatches('smtp.example.net:587', 'smtp.example.net')).toBe(false);
    expect(hostMatches('smtp.example.net:587', 'smtp.example.net:587')).toBe(
      true,
    );
    expect(hostMatches('*.example.org', 'eu.example.org')).toBe(true);
    expect(hostMatches('*.example.org', 'a.b.example.org')).toBe(false);
    expect(hostMatches('*.example.org', 'example.org')).toBe(false);
    expect(hostMatches('*.example.org', 'badexample.org')).toBe(false);
  });
});
