import { describe, expect, test } from 'bun:test';
import { parseSnapshot, versionLine } from './interface-surface.ts';

describe('parseSnapshot', () => {
  test('wit: each import and export is an entry, keyed by its version line', () => {
    const wit = (http: string): string =>
      `package root:component;\n\nworld root {\n  import wasi:clocks/monotonic-clock@0.3.2;\n  import wasi:http/types@${http};\n  export wasi:http/handler@0.3.2;\n}\n`;
    const before = parseSnapshot('wit', wit('0.3.2'));
    expect([...before.entries.keys()]).toEqual([
      'import wasi:clocks/monotonic-clock@0.3',
      'import wasi:http/types@0.3',
      'export wasi:http/handler@0.3',
    ]);
    expect(before.version).toBeUndefined();
    expect(parseSnapshot('wit', wit('0.3.3'))).toEqual(before);
    expect(
      parseSnapshot('wit', wit('0.4.0')).entries.has(
        'import wasi:http/types@0.4',
      ),
    ).toBe(true);
    expect(
      parseSnapshot(
        'wit',
        'package a:b@1.2.0;\nworld w { export run: func() -> u32; }\n',
      ),
    ).toEqual({
      version: '1.2.0',
      entries: new Map([['export run', 'func() -> u32']]),
    });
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
    expect(versionLine('01.0.0')).toBe('1');
    expect(versionLine('0.03')).toBe('0.3');
    expect(versionLine('0.10')).toBe('0.10');
    expect(versionLine('1.4.0')).toBe('1');
    expect(versionLine('0.3.2')).toBe('0.3');
    expect(versionLine('0.4.0')).toBe('0.4');
    expect(versionLine('beta')).toBe('beta');
    expect(versionLine(undefined)).toBeUndefined();
  });
});

describe('parseSnapshot: statements and shapes', () => {
  test('wit: comments are dropped and a statement may span lines', () => {
    const surface = parseSnapshot(
      'wit',
      [
        'package a:b@1.2.0;',
        '/* import commented: func();',
        '   export gone: func(); */',
        'world w {',
        '  // import also-gone: func();',
        '  use wasi:http/types@0.3.2.{',
        '    request, response',
        '  };',
        '  import log: interface {',
        '    log: func(message: string);',
        '  }',
        '  export handle: func(',
        '    request: request,',
        '  ) -> response;',
        '}',
      ].join('\n'),
    );
    expect(surface).toEqual({
      version: '1.2.0',
      entries: new Map([
        ['use wasi:http/types@0.3 request', ''],
        ['use wasi:http/types@0.3 response', ''],
        ['import log', 'interface{ log: func(message: string); }'],
        ['export handle', 'func( request: request, ) -> response'],
      ]),
    });
  });

  test('wit: feature gates are dropped, each used name is its own entry, a pre-release keeps its line', () => {
    const surface = parseSnapshot(
      'wit',
      [
        'package a:b@0.10.0;',
        'world w {',
        '  @since(version = 0.2.0) import wasi:io/poll@0.2.6;',
        '  @unstable(feature = x) export run: func();',
        '  use wasi:io/streams@0.2.0-rc.1.{input-stream, output-stream};',
        '}',
      ].join('\n'),
    );
    expect(surface).toEqual({
      version: '0.10.0',
      entries: new Map([
        ['import wasi:io/poll@0.2', ''],
        ['export run', 'func()'],
        ['use wasi:io/streams@0.2 input-stream', ''],
        ['use wasi:io/streams@0.2 output-stream', ''],
      ]),
    });
    expect(
      parseSnapshot(
        'wit',
        'world w { use wasi:io/streams@0.2.0.{input-stream}; }',
      ).entries,
    ).toEqual(new Map([['use wasi:io/streams@0.2 input-stream', '']]));
  });

  test('wit: a keyword is a whole word, so import-error is no statement', () => {
    expect(
      parseSnapshot(
        'wit',
        'interface api { enum kind { import-error, export-ok } f: func(); export-thing: func(); }',
      ).unread,
    ).toBeUndefined();
  });

  test('json: a version is kept as written; a number with a fraction is refused', () => {
    expect(
      parseSnapshot('exports', '{"version":"0.10","exports":{}}').version,
    ).toBe('0.10');
    expect(parseSnapshot('exports', '{"version":2,"exports":{}}').version).toBe(
      '2',
    );
    expect(() =>
      parseSnapshot('exports', '{"version":0.10,"exports":{}}'),
    ).toThrow('write the version as a string');
  });

  test('json: each field of an object field is an entry of its own', () => {
    expect(
      parseSnapshot(
        'routes',
        JSON.stringify([
          {
            method: 'get',
            path: '/x',
            response: { id: 'string', page: { next: 'string' } },
          },
        ]),
      ).entries,
    ).toEqual(
      new Map([
        ['GET /x response.id', '"string"'],
        ['GET /x response.page.next', '"string"'],
        ['GET /x', '{}'],
      ]),
    );
  });
});
