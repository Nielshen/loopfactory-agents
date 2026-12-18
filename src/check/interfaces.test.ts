import { afterAll, describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { interfaceLinesOf, interfaceProblems } from '../handoff/body-check.ts';
import { fixtureRepo, removeFixtures } from '../quality/test-repo.ts';
import type { FixtureRepo } from '../quality/test-repo.ts';
import { checkInterfaces, parseSnapshot, versionLine } from './interfaces.ts';
import type { InterfaceSnapshot } from './interfaces.ts';

afterAll(removeFixtures);

/** Matches a string that holds `text`. */
function containing(text: string): string {
  return expect.stringContaining(text) as string;
}

const ROUTES = 'routes.snapshot.json';
const SNAPSHOT: InterfaceSnapshot = { snapshot: ROUTES, kind: 'routes' };
const ALERTS = {
  method: 'GET',
  path: '/api/v1/alerts',
  request: 'AlertsQuery',
  response: 'AlertPage',
  roles: ['member', 'admin'],
};
const HEALTH = {
  method: 'GET',
  path: '/api/v1/health',
  response: 'Health',
  roles: [],
};
const DEPLOYS = {
  method: 'GET',
  path: '/api/v1/deployments',
  request: 'DeploymentsQuery',
  response: 'DeploymentPage',
  roles: ['admin'],
};

function routes(version: string, ...list: readonly object[]): string {
  return `${JSON.stringify({ version, routes: list }, undefined, 2)}\n`;
}

const BODY = `## Summary

Adds the deployments route.

## Findings

None

<!-- handoff:start -->
## Handoff

Friction: none
Lesson: none
<!-- handoff:end -->
`;
const LINE = 'Interface: adds GET /api/v1/deployments; no route removed\n';

/** `main` with the route snapshot, then a feature branch. */
async function repo(): Promise<FixtureRepo> {
  const made = await fixtureRepo('interfaces-', {
    [ROUTES]: routes('1', ALERTS, HEALTH),
  });
  await made.git('switch', '--quiet', '-c', 'feat/x');
  return made;
}

async function run(
  made: FixtureRepo,
  body: string | undefined,
  snapshots: readonly InterfaceSnapshot[] = [SNAPSHOT],
): Promise<{ messages: string[]; notices: readonly string[] }> {
  const env = { ...made.env };
  if (body !== undefined) {
    const file = join(made.root, '.git', 'pr-body.md');
    await writeFile(file, body);
    env.LOOPFACTORY_PR_BODY_FILE = file;
  }
  const result = await checkInterfaces(made.root, snapshots, env);
  return {
    messages: result.findings.map((finding) => finding.message),
    notices: result.notices,
  };
}

describe('interfaces', () => {
  test('an unchanged snapshot is not listed and needs no line', async () => {
    const made = await repo();
    expect(await run(made, BODY)).toEqual({ messages: [], notices: [] });
  });

  test('an added route passes with the Interface line', async () => {
    const made = await repo();
    await made.commit('add', {
      [ROUTES]: routes('1', ALERTS, HEALTH, DEPLOYS),
    });
    const { messages, notices } = await run(made, `${LINE}\n${BODY}`);
    expect(messages).toEqual([]);
    expect(notices).toEqual([`interface changed: ${ROUTES} (routes)`]);
  });

  test('an added route fails without the Interface line', async () => {
    const made = await repo();
    await made.commit('add', {
      [ROUTES]: routes('1', ALERTS, HEALTH, DEPLOYS),
    });
    const { messages } = await run(made, BODY);
    expect(messages).toEqual([
      containing(
        `the interface snapshot ${ROUTES} changed: add an "Interface:" line`,
      ),
    ]);
  });

  test('a removed route fails, even with the Interface line', async () => {
    const made = await repo();
    await made.commit('remove', { [ROUTES]: routes('1', ALERTS) });
    const { messages } = await run(
      made,
      `Interface: removes the health route for good\n${BODY}`,
    );
    expect(messages).toEqual([
      'removed within version 1: GET /api/v1/health. Keep them, or move to a new version',
    ]);
  });

  test('a changed type and a removed role fail; an added role and prose pass', async () => {
    const made = await repo();
    await made.commit('change', {
      [ROUTES]: routes(
        '1',
        { ...ALERTS, response: 'AlertList', roles: ['admin'] },
        { ...HEALTH, roles: ['member'], summary: 'Is the app up?' },
      ),
    });
    const { messages } = await run(made, `${LINE}${BODY}`);
    expect(messages).toEqual([
      'removed within version 1: GET /api/v1/alerts role member. Keep them, or move to a new version',
      'type changed within version 1: GET /api/v1/alerts: {"request":"AlertsQuery","response":"AlertPage"} → {"request":"AlertsQuery","response":"AlertList"}. Add a new entry instead, or move to a new version',
    ]);
  });

  test('a new major version may remove; the change is still listed', async () => {
    const made = await repo();
    await made.commit('v2', { [ROUTES]: routes('2', ALERTS) });
    const { messages, notices } = await run(made, `${LINE}${BODY}`);
    expect(messages).toEqual([]);
    expect(notices).toEqual([
      `interface changed: ${ROUTES} (routes)`,
      `${ROUTES}: version 1 → 2, removals allowed`,
    ]);
  });

  test('"Interface: none" fails when a snapshot changed', async () => {
    const made = await repo();
    await made.commit('add', {
      [ROUTES]: routes('1', ALERTS, HEALTH, DEPLOYS),
    });
    const { messages } = await run(made, `Interface: none\n${BODY}`);
    expect(messages).toEqual([containing('the body says "Interface: none"')]);
  });

  test('without a pull request body the line is not checked, with a notice', async () => {
    const made = await repo();
    await made.commit('add', {
      [ROUTES]: routes('1', ALERTS, HEALTH, DEPLOYS),
    });
    const env = { ...made.env, GITHUB_ACTIONS: 'true' };
    const result = await checkInterfaces(made.root, [SNAPSHOT], env);
    expect(result.findings).toEqual([]);
    expect(result.notices).toContain(
      'no pull request body: the Interface: line is not checked',
    );
  });

  test('a new snapshot is listed; a missing or unreadable one fails', async () => {
    const made = await repo();
    await made.commit('wit', {
      'test/component.wit.snapshot': 'package root:component;\n',
      'broken.json': '{',
    });
    const { messages, notices } = await run(made, `${LINE}${BODY}`, [
      SNAPSHOT,
      { snapshot: 'test/component.wit.snapshot', kind: 'wit' },
      { snapshot: 'ops.v1.json', kind: 'ops' },
      { snapshot: 'broken.json', kind: 'exports' },
    ]);
    expect(notices).toEqual([
      'interface changed: test/component.wit.snapshot (wit)',
    ]);
    expect(messages).toEqual([
      containing('the ops snapshot ops.v1.json is missing'),
      containing('broken.json is not a exports snapshot'),
    ]);
  });

  test('no snapshots: green without reading the repo', async () => {
    const result = await checkInterfaces('/nonexistent', [], {});
    expect(result.findings).toEqual([]);
  });
});

describe('parseSnapshot', () => {
  test('wit: each import and export is an entry; a new interface version is a removal', () => {
    const wit = (http: string): string =>
      `package root:component;\n\nworld root {\n  import wasi:clocks/monotonic-clock@0.3.2;\n  import wasi:http/types@${http};\n  export wasi:http/handler@0.3.2;\n}\n`;
    const before = parseSnapshot('wit', wit('0.3.2'));
    expect([...before.entries.keys()]).toEqual([
      'import wasi:clocks/monotonic-clock@0.3.2',
      'import wasi:http/types@0.3.2',
      'export wasi:http/handler@0.3.2',
    ]);
    expect(before.version).toBeUndefined();
    const after = parseSnapshot('wit', wit('0.3.3'));
    expect(after.entries.has('import wasi:http/types@0.3.2')).toBe(false);
    expect(
      parseSnapshot(
        'wit',
        'package a:b@1.2.0;\nworld w { export run: func() -> u32; }\n',
      ),
    ).toEqual({ version: '1.2.0', entries: new Map() });
    expect(
      parseSnapshot('wit', 'package a:b@1.2.0;\nexport run: func() -> u32;\n')
        .entries,
    ).toEqual(new Map([['export run', 'func() -> u32']]));
  });

  test('ops: ops by id without status and prose, error codes and capabilities', () => {
    const surface = parseSnapshot(
      'ops',
      JSON.stringify({
        protocol: 'v1',
        capabilities: ['identity'],
        errors: [{ code: 'forbidden', httpStatus: 403 }],
        ops: [
          {
            id: 'identity.session.get',
            status: 'stable',
            session: true,
            request: 'SessionRequest',
            value: 'Session',
            summary: 'The current session.',
          },
        ],
      }),
    );
    expect(surface).toEqual({
      version: 'v1',
      entries: new Map([
        [
          'op identity.session.get',
          '{"request":"SessionRequest","session":true,"value":"Session"}',
        ],
        ['error forbidden', '{"httpStatus":403}'],
        ['capability identity', 'provided'],
      ]),
    });
  });

  test('exports: names with their types; a bad shape throws', () => {
    expect(
      parseSnapshot(
        'exports',
        JSON.stringify({ version: '0.4.1', exports: { Button: 'Component' } }),
      ),
    ).toEqual({
      version: '0.4.1',
      entries: new Map([['export Button', '"Component"']]),
    });
    expect(() => parseSnapshot('exports', '{"Button":"x"}')).toThrow('exports');
    expect(() => parseSnapshot('routes', '[{"path":"/x"}]')).toThrow('method');
    expect(() => parseSnapshot('ops', '{}')).toThrow('ops');
  });
});

describe('versionLine', () => {
  test('the major, the minor below 1, or the text', () => {
    expect(versionLine('v1')).toBe('1');
    expect(versionLine('1.4.0')).toBe('1');
    expect(versionLine('0.3.2')).toBe('0.3');
    expect(versionLine('0.4.0')).toBe('0.4');
    expect(versionLine('beta')).toBe('beta');
    expect(versionLine(undefined)).toBeUndefined();
  });
});

describe('the Interface line', () => {
  test('is read in any case, as a list item or bold, outside code and comments', () => {
    expect(
      interfaceLinesOf(
        [
          'interface: adds a route',
          '- **Interface:** adds an op',
          '```',
          'Interface: in code',
          '```',
          '<!-- Interface: in a comment -->',
        ].join('\n'),
      ),
    ).toEqual(['adds a route', 'adds an op']);
  });

  test('needs a few words when a snapshot changed, and nothing otherwise', () => {
    expect(interfaceProblems('', [])).toEqual([]);
    expect(
      interfaceProblems('Interface: adds the alerts route', ['r']),
    ).toEqual([]);
    expect(interfaceProblems('Interface: TODO', ['r'])).toEqual([
      containing('does not say what changed in r'),
    ]);
    expect(interfaceProblems('Interface: routes', ['r'])).toEqual([
      containing('at least 3 words'),
    ]);
  });
});
