import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRIVATE_ALLOWLIST, checkPrivate, privateFindings } from './private.ts';
import { ipv6Groups, stringContents } from './public-fixtures.ts';
import { exec } from './shared.ts';

// IPv4 samples are put together at run time, so this file itself passes the
// `private` rule; host names and IPv6 addresses are scanned only in fixtures.
const PUBLIC_IP = ['8', '8', '8', '8'].join('.');
const PRIVATE_IP = ['10', '1', '2', '3'].join('.');
const FOUR_PART = ['1', '2', '3', '4'].join('.');
const GLOBAL_IPV6 = '2620:fe::fe';
const FIXTURE = 'fixtures/data.json';
// Mail-shaped samples too: outside a fixture the rule refuses any e-mail domain.
const AT = '@';

function found(text: string, file = FIXTURE): string[] {
  const fixture = file.endsWith('.ts') ? 'code' : 'text';
  return privateFindings(file, text, [], {
    allowInternalRanges: false,
    fixture,
  }).map((finding) => finding.message);
}

describe('the public fixture allow-list', () => {
  test('each name or address outside the reserved ones fails', () => {
    const cases: [string, string][] = [
      ['db.internal', 'host name: db.internal'],
      ['api.default.svc', 'host name: api.default.svc'],
      ['printer.local', 'host name: printer.local'],
      ['files.photography', 'host name: files.photography'],
      [PUBLIC_IP, `IP address: ${PUBLIC_IP}`],
      [PRIVATE_IP, `IP address: ${PRIVATE_IP}`],
      [GLOBAL_IPV6, `IPv6 address: ${GLOBAL_IPV6}`],
      ['fd00::1', 'IPv6 address: fd00::1'],
      ['0.0.0.0', 'IP address: 0.0.0.0'],
      [`ops${AT}db.internal`, `e-mail address: ops${AT}db.internal`],
      ['DB.Internal', 'host name: DB.Internal'],
      ['пример.рф', 'host name: пример.рф'],
      ['dead:beef::cafe', 'IPv6 address: dead:beef::cafe'],
    ];
    for (const [text, message] of cases)
      expect(found(`"host": "${text}"`)).toEqual([message]);
  });

  test('escaped, protocol-relative, leading-dot and Unicode forms are found', () => {
    const cases: [string, string][] = [
      [
        String.raw`{"url":"https:\/\/db.internal\/x"}`,
        'host name: db.internal',
      ],
      ['next=https%3A%2F%2Fdb.internal%2Fx', 'host name: db.internal'],
      ['host: db%2einternal', 'host name: db.internal'],
      ["fetch('//db.internal/x')", 'host name: db.internal'],
      ['NO_PROXY=.corp.internal,localhost', 'host name: .corp.internal'],
      ['domain: .corp.internal', 'host name: .corp.internal'],
      ['Host: DB.ACME.IO', 'host name: DB.ACME.IO'],
      ['https://пример.рф/', 'host name: пример.рф'],
      ['http://db。internal/', 'host name: db。internal'],
      ['ip:fd00::1', 'IPv6 address: fd00::1'],
    ];
    for (const [text, message] of cases) expect(found(text)).toEqual([message]);
  });

  test('a version skip never hides an address outside a version', () => {
    const shapes = [
      `[[ $ip == ${PUBLIC_IP} ]]`,
      `conversion: ${PUBLIC_IP}`,
      `k: ^${PUBLIC_IP}`,
    ];
    for (const line of shapes)
      expect(found(line)).toEqual([`IP address: ${PUBLIC_IP}`]);
    for (const line of [...shapes, `version: ${PUBLIC_IP}`])
      expect(
        privateFindings('run.sh', line, []).map((finding) => finding.message),
      ).toEqual([`IP address: ${PUBLIC_IP}`]);
  });

  test('a private range fails even with the internal-ranges switch on', () => {
    const messages = privateFindings(FIXTURE, PRIVATE_IP, [], {
      allowInternalRanges: true,
      fixture: 'text',
    });
    expect(messages).toHaveLength(1);
  });

  test('every reserved form passes', () => {
    const text = [
      'example.com www.example.org api.example.net EXAMPLE.COM',
      'shop.example db.test mail.invalid localhost app.localhost',
      '*.example.com and example.com. at the end of a sentence.',
      'https://api.example.com:8443/v1 http://localhost:3000/ ws://db.test',
      `ops${AT}mail.example.org git${AT}example.com:org/repo.git`,
      '192.0.2.1 198.51.100.7 203.0.113.250 127.0.0.1 127.8.9.10',
      '2001:db8::1 2001:0db8:0:0:0:0:0:1 2001:db8::/32 ::1',
      'http://[2001:db8::7]:8080/ and [::1]:53',
    ].join('\n');
    expect(found(text)).toEqual([]);
  });

  test('finds hosts in URLs, bare hosts and bracketed IPv6', () => {
    expect(found('url: https://db.internal:5432/x?y=1')).toEqual([
      'host name: db.internal',
    ]);
    expect(found(`dsn: postgres://app:pw${AT}db.internal/app`)).toEqual([
      'host name: db.internal',
    ]);
    expect(found('url: http://cache:6379/')).toEqual(['host name: cache']);
    expect(
      found(`uses: docker://alpine${AT}sha256:4bcf and docker://alpine:3.19`),
    ).toEqual([]);
    expect(found('image: docker://registry.internal/app:1')).toEqual([
      'host name: registry.internal',
    ]);
    expect(found('host = db.internal:5432')).toEqual([
      'host name: db.internal',
    ]);
    expect(found('san: *.apps.svc.cluster.local')).toEqual([
      'host name: *.apps.svc.cluster.local',
    ]);
    expect(found(`url: http://[${GLOBAL_IPV6}]:53/`)).toEqual([
      `IPv6 address: ${GLOBAL_IPV6}`,
    ]);
    expect(found(`listen: [${GLOBAL_IPV6}]:53`)).toEqual([
      `IPv6 address: ${GLOBAL_IPV6}`,
    ]);
  });

  test('versions, file names and code are no hosts or addresses', () => {
    const text = [
      `"version": "${FOUR_PART}", "node-version": ${FOUR_PART}`,
      `version = "${FOUR_PART}", server_version: ${FOUR_PART}, pkg>=${FOUR_PART}, x==${FOUR_PART}, pkg~=${FOUR_PART}`,
      `v${FOUR_PART} ${FOUR_PART}-beta.1 1.2.3 1.2.3-rc.4 2.0.0+build.5`,
      'index.ts package.json notes.md src/check/private.ts foo.test.ts .env.local',
      'path.join(a, b) and Object.entries(x), //TODO and // later',
      'e.g. this, i.e. that; 1.5em 0.75rem',
      'at 12:34:56 on 2026-12-18T10:00:00Z, mac 00:1a:2b:3c:4d:5e',
      'use serde::de::Error; std::net::Ipv6Addr; a::before',
      'ref: ${{ github.event.number }} {{ .Values.db.host }} ${config.db.host}',
    ].join('\n');
    expect(found(text)).toEqual([]);
  });

  test('a four-part version without a version context is still an IP', () => {
    expect(found(`"host": "${FOUR_PART}"`)).toEqual([
      `IP address: ${FOUR_PART}`,
    ]);
  });

  test('in a code file a bare name counts only inside a string literal', () => {
    const code = [
      'const db = options.names.length + process.env.HOME;',
      "const label = 'Object.keys'; // comment.here",
      "const host = 'db.internal'; // see backup.internal",
      'const url = `https://cache.internal/${path}`;',
      "import { x } from './util.ts';",
    ].join('\n');
    expect(found(code, 'fixtures/app.ts')).toEqual([
      'host name: db.internal',
      'host name: cache.internal',
    ]);
  });

  test('stringContents keeps the literals only', () => {
    expect(stringContents(String.raw`a.b('c.d', "e\"f.g") // h.i`)).toBe(
      '     c.d    e  f.g   ',
    );
  });

  test('ipv6Groups expands an address and refuses what is none', () => {
    expect(ipv6Groups('2001:db8::1')).toEqual([
      0x20_01, 0x0d_b8, 0, 0, 0, 0, 0, 1,
    ]);
    expect(ipv6Groups('::ffff:192.0.2.1')).toEqual([
      0, 0, 0, 0, 0, 0xff_ff, 0xc0_00, 0x02_01,
    ]);
    for (const text of [
      '12:34:56',
      '1:2:3:4:5:6:7',
      '1::2::3',
      `${FOUR_PART}::`,
    ])
      expect(ipv6Groups(text)).toBeUndefined();
  });
});

describe('checkPrivate with publicFixtures', () => {
  async function repo(allowlist?: unknown): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-fixtures-'));
    await exec(['git', 'init', '-q'], { cwd: root });
    await mkdir(join(root, 'fixtures'));
    await writeFile(join(root, FIXTURE), '{ "host": "db.internal" }\n');
    await writeFile(join(root, 'notes.md'), 'runs on db.internal\n');
    if (allowlist !== undefined)
      await writeFile(
        join(root, PRIVATE_ALLOWLIST),
        `${JSON.stringify(allowlist)}\n`,
      );
    return root;
  }

  async function lines(root: string, globs?: string[]): Promise<string[]> {
    const result = await checkPrivate(root, {
      names: [],
      ...(globs === undefined ? {} : { publicFixtures: globs }),
    });
    return result.findings.map(
      (finding) => `${finding.file ?? ''}: ${finding.message}`,
    );
  }

  test('scans only the files of the globs', async () => {
    const root = await repo();
    expect(await lines(root)).toEqual([]);
    expect(await lines(root, ['fixtures/**'])).toEqual([
      `${FIXTURE}: host name: db.internal`,
    ]);
  });

  test('an allow entry with a reason allows a host; one without is red', async () => {
    const entry = {
      path: FIXTURE,
      pattern: String.raw`db\.internal`,
      reason: 'the fixture of the internal-name refusal',
    };
    expect(await lines(await repo([entry]), ['fixtures/**'])).toEqual([]);
    expect(
      await lines(await repo([{ ...entry, reason: '' }]), ['fixtures/**']),
    ).toEqual([
      `${PRIVATE_ALLOWLIST}: entry 1 needs a path, a pattern and a reason`,
      `${FIXTURE}: host name: db.internal`,
    ]);
    expect(
      await lines(await repo([{ ...entry, reason: 'test data' }]), [
        'fixtures/**',
      ]),
    ).toEqual([
      `${PRIVATE_ALLOWLIST}: entry 1 needs a reason of 3 words or more: say why the match is public`,
      `${FIXTURE}: host name: db.internal`,
    ]);
  });
});
