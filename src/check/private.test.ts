import { describe, expect, test } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRIVATE_ALLOWLIST, checkPrivate, privateFindings } from './private.ts';
import { exec } from './shared.ts';

// The private-looking samples are put together at run time, so this file
// itself passes the rule it tests.
const HOME_PATH = ['', 'Users', 'alice', 'code', 'app'].join('/');
const LINUX_HOME = ['', 'home', 'bob', '.config'].join('/');
const MAIL = ['alice', 'mail.test-domain.io'].join('@');
const LAN_IP = ['192', '168', '1', '23'].join('.');
const ROOT_HOME = ['', 'root', '.ssh'].join('/');
const JSON_HOME = ['', 'Users', 'alice', 'x'].join('\\/');
const JSON_WINDOWS_HOME = ['C:', 'Users', 'carol'].join('\\\\');
const WINDOWS_HOME = ['C:', 'Users', 'carol', 'x'].join('\\');

function messages(text: string, names: readonly string[] = []): string[] {
  return privateFindings('f.md', text, names).map((finding) => finding.message);
}

function expectOnly(found: readonly string[], text: string): void {
  expect(found).toHaveLength(1);
  expect(found.join('\n')).toContain(text);
}

describe('privateFindings', () => {
  test('passes generic placeholders', () => {
    const text = [
      '~/code/app and $HOME/.config',
      ['', 'home', 'user', 'x'].join('/'),
      ['', 'Users', '<you>', 'x'].join('/'),
      ['someone', 'example.com'].join('@'),
      'git@github.com:owner/repo.git',
      'version 1.2.3 and 127.0.0.1 and 0.0.0.0 and 192.0.2.10',
      '"@types/bun": "1.4.5", oxlint@1.96.0',
    ].join('\n');
    expect(messages(text)).toEqual([]);
  });

  test('fails on home-directory paths', () => {
    expectOnly(messages(`cd ${HOME_PATH}`), 'home-directory path');
    expectOnly(messages(LINUX_HOME), 'home-directory path');
    expectOnly(messages(WINDOWS_HOME), 'home-directory path');
    expectOnly(messages(ROOT_HOME), 'home-directory path');
    expectOnly(messages(`"path": "${JSON_HOME}"`), 'home-directory path');
    expectOnly(
      messages(`"path": "${JSON_WINDOWS_HOME}"`),
      'home-directory path',
    );
  });

  test('fails on e-mail addresses', () => {
    expectOnly(messages(`mail ${MAIL}`), 'e-mail address');
  });

  test('fails on IP addresses', () => {
    expectOnly(messages(`host ${LAN_IP}`), 'IP address');
  });

  test('fails on a listed private name without printing it', () => {
    const found = messages('built for Acme Widgets in 2026', [
      'nobody',
      'acme widgets',
    ]);
    expect(found).toEqual(['private name #2 from the private names list']);
  });

  test('matches names between non-alphanumeric boundaries', () => {
    expect(messages('acmeish', ['acme'])).toEqual([]);
    expect(messages('acme_widgets and x-acme', ['acme'])).toHaveLength(1);
    expect(messages('see acme_tools', ['acme'])).toHaveLength(1);
  });

  test('allows the internal ranges only behind the switch, never a public IP', () => {
    const internal = [
      ['10', '0', '0', '1'],
      ['172', '16', '0', '0'],
      ['172', '31', '255', '1'],
      ['192', '168', '1', '23'],
      ['169', '254', '169', '254'],
      ['100', '64', '0', '1'],
      ['100', '127', '255', '254'],
    ].map((octets) => octets.join('.'));
    const outside = [
      ['8', '8', '8', '8'],
      ['172', '32', '0', '1'],
      ['100', '128', '0', '1'],
      ['169', '255', '0', '1'],
    ].map((octets) => octets.join('.'));
    const text = [...internal, ...outside].join('\n');
    expect(messages(text)).toHaveLength(internal.length + outside.length);
    const allowed = privateFindings('f.md', text, [], {
      allowInternalRanges: true,
    }).map((finding) => finding.message);
    expect(allowed).toEqual(outside.map((ip) => `IP address: ${ip}`));
  });

  test('skips version strings that look like an IP', () => {
    const fourPart = ['1', '2', '3', '4'].join('.');
    expect(messages(`image v${fourPart} and V${fourPart}`)).toEqual([]);
    expect(messages(`release ${fourPart}-beta.1 and ${fourPart}-rc2`)).toEqual(
      [],
    );
    expectOnly(messages(`host ${fourPart}`), 'IP address');
    const publicIp = ['8', '8', '8', '8'].join('.');
    expectOnly(messages(`srv${publicIp}`), 'IP address');
    expectOnly(messages(`${publicIp}-dns`), 'IP address');
  });

  test('reports the line', () => {
    expect(privateFindings('f.md', `a\nb ${MAIL}`, [])[0]?.line).toBe(2);
  });
});

describe('checkPrivate', () => {
  test('scans the files of a repo, untracked ones included, ignored ones not', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-private-'));
    await exec(['git', 'init', '-q'], { cwd: root });
    await writeFile(join(root, '.gitignore'), 'ignored.txt\n');
    await writeFile(join(root, 'clean.md'), 'nothing here\n');
    await writeFile(join(root, 'leak.md'), `see ${HOME_PATH}\n`);
    await writeFile(join(root, 'ignored.txt'), `see ${HOME_PATH}\n`);
    const result = await checkPrivate(root, { names: [] });
    expect(result.findings.map((finding) => finding.file)).toEqual(['leak.md']);
  });

  test('checks the file paths too', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-private-'));
    await exec(['git', 'init', '-q'], { cwd: root });
    await writeFile(join(root, 'notes-acme.md'), 'nothing here\n');
    const result = await checkPrivate(root, { names: ['acme'] });
    expect(result.findings).toEqual([
      {
        file: 'notes-acme.md',
        message:
          'in the file path: private name #1 from the private names list',
      },
    ]);
  });

  test('passes the internal-ranges switch on', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-private-'));
    await exec(['git', 'init', '-q'], { cwd: root });
    await writeFile(join(root, 'net.md'), `pod network ${LAN_IP}\n`);
    expect(
      (await checkPrivate(root, { names: [], allowInternalRanges: true }))
        .findings,
    ).toEqual([]);
    expect(
      (await checkPrivate(root, { names: [] })).findings.map(
        (finding) => finding.file,
      ),
    ).toEqual(['net.md']);
  });

  test('says when no private names list is available', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-private-'));
    await exec(['git', 'init', '-q'], { cwd: root });
    const result = await checkPrivate(root, { names: undefined });
    expectOnly(result.notices, 'no private names list');
  });
});

describe('the private allowlist', () => {
  const ALLOWED_MAIL = ['support', 'shop.test-domain.io'].join('@');

  async function repo(
    files: Record<string, string>,
    allowlist: unknown,
  ): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-private-'));
    await exec(['git', 'init', '-q'], { cwd: root });
    await Promise.all([
      ...Object.entries(files).map(([file, text]) =>
        writeFile(join(root, file), text),
      ),
      writeFile(
        join(root, PRIVATE_ALLOWLIST),
        `${JSON.stringify(allowlist, undefined, 2)}\n`,
      ),
    ]);
    return root;
  }

  async function found(root: string, names: string[] = []): Promise<string[]> {
    const result = await checkPrivate(root, { names });
    return result.findings.map(
      (finding) => `${finding.file ?? ''}: ${finding.message}`,
    );
  }

  test('an entry allows its pattern in its file only', async () => {
    const root = await repo(
      {
        'contact.md': `mail ${ALLOWED_MAIL}\n`,
        'other.md': `mail ${ALLOWED_MAIL}\n`,
      },
      [
        {
          path: 'contact.md',
          pattern: String.raw`support@shop\.test-domain\.io`,
          reason: 'the public support address',
        },
      ],
    );
    expect(await found(root)).toEqual([
      `other.md: e-mail address: ${ALLOWED_MAIL}`,
    ]);
  });

  test('a pattern is a masked literal: a wildcard or a partial match is red', async () => {
    const root = await repo({ 'contact.md': `mail ${ALLOWED_MAIL}\n` }, [
      { path: 'contact.md', pattern: 'support', reason: 'only a part' },
      { path: 'contact.md', pattern: 'support@.*', reason: 'far too wide' },
      { path: 'contact.md', pattern: '.+@.+', reason: 'far too wide' },
      {
        path: 'contact.md',
        pattern: ['', 'Users', '.*'].join(String.raw`\/`),
        reason: 'a home path',
      },
      { path: 'contact.md', pattern: '(', reason: 'a broken pattern' },
    ]);
    const masked = 'is no masked literal: escape every . and /, no wildcards';
    expect(await found(root)).toEqual([
      `${PRIVATE_ALLOWLIST}: entry 2 ${masked}`,
      `${PRIVATE_ALLOWLIST}: entry 3 ${masked}`,
      `${PRIVATE_ALLOWLIST}: entry 4 ${masked}`,
      `${PRIVATE_ALLOWLIST}: entry 5 ${masked}`,
      `${PRIVATE_ALLOWLIST}: entry 1 allows nothing in contact.md; remove it`,
      `contact.md: e-mail address: ${ALLOWED_MAIL}`,
    ]);
  });

  test('an entry path may be a glob, so one entry covers a generated tree', async () => {
    const root = await repo(
      {
        'dev.yaml': `mail ${ALLOWED_MAIL}\n`,
        'prod.yaml': `mail ${ALLOWED_MAIL}\n`,
        'notes.md': `mail ${ALLOWED_MAIL}\n`,
      },
      [
        {
          path: '*.yaml',
          pattern: String.raw`support@shop\.test-domain\.io`,
          reason: 'the upstream chart names it',
        },
      ],
    );
    expect(await found(root)).toEqual([
      `notes.md: e-mail address: ${ALLOWED_MAIL}`,
    ]);
  });

  test('an entry whose path matches every file is red', async () => {
    const root = await repo(
      { 'contact.md': `mail ${ALLOWED_MAIL}\n` },
      ['*', '**', '**/*'].map((path) => ({
        path,
        pattern: String.raw`support@shop\.test-domain\.io`,
        reason: 'far too broad',
      })),
    );
    expect(await found(root)).toEqual([
      `${PRIVATE_ALLOWLIST}: entry 1 path matches every file: name a file or a directory`,
      `${PRIVATE_ALLOWLIST}: entry 2 path matches every file: name a file or a directory`,
      `${PRIVATE_ALLOWLIST}: entry 3 path matches every file: name a file or a directory`,
      `contact.md: e-mail address: ${ALLOWED_MAIL}`,
    ]);
  });

  test('an entry without a reason or unused is red', async () => {
    const root = await repo({ 'contact.md': `mail ${ALLOWED_MAIL}\n` }, [
      {
        path: 'contact.md',
        pattern: String.raw`support@shop\.test-domain\.io`,
        reason: ' ',
      },
      { path: 'gone.md', pattern: 'x', reason: 'a stale entry' },
    ]);
    expect(await found(root)).toEqual([
      `${PRIVATE_ALLOWLIST}: entry 1 needs a path, a pattern and a reason`,
      `${PRIVATE_ALLOWLIST}: entry 2 allows nothing in gone.md; remove it`,
      `contact.md: e-mail address: ${ALLOWED_MAIL}`,
    ]);
  });

  test('a file that is no list of entries is red', async () => {
    const root = await repo({}, { path: 'x' });
    expect(await found(root)).toEqual([
      `${PRIVATE_ALLOWLIST}: not a JSON list of { path, pattern, reason } entries`,
    ]);
  });

  test('never allows a listed private name; the allowlist itself is scanned like any file', async () => {
    const root = await repo({ 'notes.md': 'made for acme\n' }, [
      { path: 'notes.md', pattern: 'acme', reason: 'tries to hide a name' },
      {
        path: 'notes.md',
        pattern: 'x',
        reason: `ask ${ALLOWED_MAIL} for it`,
      },
    ]);
    const lines = await found(root, ['acme']);
    expect(lines.slice(0, 3)).toEqual([
      `${PRIVATE_ALLOWLIST}: entry 1 allows nothing in notes.md; remove it`,
      `${PRIVATE_ALLOWLIST}: entry 2 allows nothing in notes.md; remove it`,
      'notes.md: private name #1 from the private names list',
    ]);
    expect(lines.slice(3).toSorted()).toEqual([
      `${PRIVATE_ALLOWLIST}: e-mail address: ${ALLOWED_MAIL}`,
      `${PRIVATE_ALLOWLIST}: private name #1 from the private names list`,
    ]);
  });
});
