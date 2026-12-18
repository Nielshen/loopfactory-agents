import { afterAll, describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { interfaceLinesOf, interfaceProblems } from '../handoff/body-check.ts';
import { fixtureRepo, removeFixtures } from '../quality/test-repo.ts';
import type { FixtureRepo } from '../quality/test-repo.ts';
import { prBody as stackBody } from '../stack.ts';
import { checkInterfaces } from './interfaces.ts';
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
    expect(notices).toEqual([
      `interface changed: ${ROUTES} (routes)`,
      `${ROUTES}: adds GET /api/v1/deployments; GET /api/v1/deployments role admin`,
    ]);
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
      'removed within version 1: GET /api/v1/health. Keep them; a breaking change moves to a new version, with an Interface: line that says "breaking" and names it',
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
      containing(
        'removed within version 1: GET /api/v1/alerts role member. Keep them;',
      ),
      containing(
        'type changed within version 1: GET /api/v1/alerts: {"request":"AlertsQuery","response":"AlertPage"} → {"request":"AlertsQuery","response":"AlertList"}. Add a new entry instead.',
      ),
    ]);
  });

  test('a new major version may remove only when the Interface line says breaking and names it', async () => {
    const made = await repo();
    await made.commit('v2', { [ROUTES]: routes('2', ALERTS) });
    const quiet = await run(made, `${LINE}${BODY}`);
    expect(quiet.messages).toEqual([
      'moves to version 2 and removes or changes GET /api/v1/health: say so on the Interface: line with the word "breaking" and the version 2',
    ]);
    expect(quiet.notices).toEqual([
      `interface changed: ${ROUTES} (routes)`,
      `${ROUTES}: version 1 → 2`,
      `${ROUTES}: breaking in 2: GET /api/v1/health`,
    ]);
    const said = await run(
      made,
      `Interface: breaking, v2 drops the health route; clients poll /alerts\n${BODY}`,
    );
    expect(said.messages).toEqual([]);
  });

  test('a move back to a lower version, or a version added or dropped, fails', async () => {
    const made = await fixtureRepo('interfaces-', {
      [ROUTES]: routes('2', ALERTS, HEALTH),
      'bare.json': `${JSON.stringify({ routes: [ALERTS] })}\n`,
    });
    await made.git('switch', '--quiet', '-c', 'feat/x');
    await made.commit('versions', {
      [ROUTES]: routes('1', ALERTS, HEALTH, DEPLOYS),
      'bare.json': routes('1', ALERTS),
    });
    const { messages } = await run(made, `${LINE}${BODY}`, [
      SNAPSHOT,
      { snapshot: 'bare.json', kind: 'routes' },
    ]);
    expect(messages).toEqual([
      'moves back from version 2 to 1: a version only goes up',
      containing('adds the version 1 to a snapshot that had none'),
    ]);
  });

  test('leading zeros do not move the version', async () => {
    const made = await repo();
    await made.commit('zero', { [ROUTES]: routes('01', ALERTS) });
    const { messages } = await run(made, `${LINE}${BODY}`);
    expect(messages).toEqual([
      containing('removed within version 01: GET /api/v1/health.'),
    ]);
  });

  test('a WASI patch bump passes with the Interface line; a move to another line is a removal', async () => {
    const wit = (http: string): string =>
      `package root:component;\n\nworld root {\n  import wasi:http/types@${http};\n  export wasi:http/handler@0.3.2;\n}\n`;
    const file = 'test/component.wit.snapshot';
    const snapshot: InterfaceSnapshot = { snapshot: file, kind: 'wit' };
    const made = await fixtureRepo('interfaces-', { [file]: wit('0.3.2') });
    await made.git('switch', '--quiet', '-c', 'feat/x');
    await made.commit('patch', { [file]: wit('0.3.3') });
    const body = `Interface: wasi:http/types moves to 0.3.3, a patch\n${BODY}`;
    expect(await run(made, body, [snapshot])).toEqual({
      messages: [],
      notices: [`interface changed: ${file} (wit)`],
    });
    expect((await run(made, BODY, [snapshot])).messages).toEqual([
      containing('add an "Interface:" line'),
    ]);
    await made.commit('line', { [file]: wit('0.4.0') });
    expect((await run(made, body, [snapshot])).messages).toEqual([
      containing('removed within version (none): import wasi:http/types@0.3.'),
    ]);
  });

  test('a field added to a spelled-out response passes; a removed one fails', async () => {
    const shaped = (fields: Record<string, string>): string =>
      routes('1', { ...HEALTH, response: fields });
    const made = await fixtureRepo('interfaces-', {
      [ROUTES]: shaped({ status: 'string' }),
    });
    await made.git('switch', '--quiet', '-c', 'feat/x');
    await made.commit('add', {
      [ROUTES]: shaped({ status: 'string', build: 'string' }),
    });
    expect((await run(made, `${LINE}${BODY}`)).messages).toEqual([]);
    await made.commit('remove', { [ROUTES]: shaped({ build: 'string' }) });
    expect((await run(made, `${LINE}${BODY}`)).messages).toEqual([
      containing('removed within version 1: GET /api/v1/health response.'),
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

  test('refuses a denial, a template slot and the example as written', () => {
    for (const value of [
      'none',
      'no interface change',
      'No changes.',
      'nothing changed',
      'unchanged',
    ])
      expect(interfaceProblems(`Interface: ${value}`, ['r'])).toEqual([
        containing(`the body says "Interface: ${value}"`),
      ]);
    for (const value of [
      '<what was added, changed or removed, and who must follow>',
      '[what changed and who]',
    ])
      expect(interfaceProblems(`Interface: ${value}`, ['r'])).toEqual([
        containing('words of your own'),
      ]);
    expect(
      interfaceProblems(
        'Interface: no breaking change; adds GET /api/v1/alerts with Page<Alert>',
        ['r'],
      ),
    ).toEqual([]);
  });

  test('the planned interface a stacked draft names is no Interface line', () => {
    const body = stackBody(
      'keys',
      'docs/specs/keys.plan.yaml',
      {
        id: 'T3',
        goal: 'Keys rotate',
        interface: 'rotate(keys: Key[]): Key[]',
        files: ['src/a.ts'],
        dependsOn: [],
        covers: [],
      },
      {
        id: 'T3',
        branch: 'feat/keys-t3',
        base: 'main',
        stacked: false,
        worktree: '/w',
        pr: undefined,
      },
      undefined,
    );
    expect(body).toContain('**Planned interface:**');
    expect(interfaceLinesOf(body)).toEqual([]);
    expect(interfaceProblems(body, ['r'])).toEqual([
      containing('add an "Interface:" line'),
    ]);
  });
});
