import { describe, expect, test } from 'bun:test';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import {
  allowedImport,
  bindingFindings,
  checkHostSeam,
  worldFindings,
} from './host-seam.ts';

const FIXTURES = join(import.meta.dir, 'fixtures', 'rust', 'host-seam');

/** The green fixture app, with a violation's files over it. */
async function fixture(
  violation?: string,
): Promise<{ root: string; files: string[] }> {
  const root = await testTempDir('host-seam-');
  await cp(join(FIXTURES, 'green'), root, { recursive: true });
  if (violation !== undefined)
    await cp(join(FIXTURES, violation), root, { recursive: true });
  const files = [
    ...new Bun.Glob('**/*').scanSync({ cwd: root, dot: true }),
  ].toSorted();
  return { root, files };
}

describe('host-seam', () => {
  test('green: bindings only in the component host.rs, the world imports wasi: and listed host interfaces, tests and comments aside', async () => {
    const { root, files } = await fixture();
    const start = performance.now();
    const result = await checkHostSeam(root, files);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(result.findings).toEqual([]);
  });

  test('a binding outside the host module is red, spread over lines or in a string; so is a host.rs of a crate without a world', async () => {
    const { root, files } = await fixture('binding');
    const result = await checkHostSeam(root, files);
    expect(
      result.findings.map((finding) => [
        finding.file,
        finding.line,
        finding.message.split(' outside')[0],
      ]),
    ).toEqual([
      ['crates/kit/src/host.rs', 2, 'names wit_bindgen'],
      ['crates/kit/src/lib.rs', 2, 'names a wasmcloud: interface'],
      ['crates/kit/src/lib.rs', 3, 'names wit_bindgen'],
      ['src/app.rs', 2, 'names wasmcloud::'],
      ['src/app.rs', 6, 'names generate!'],
    ]);
    expect(result.findings[0]?.message).toContain(
      'move the binding into src/host.rs',
    );
  });

  test('a world that imports another host interface, a function of its own or includes a foreign world is red', async () => {
    const { root, files } = await fixture('world');
    const result = await checkHostSeam(root, files);
    expect(
      result.findings.map((finding) => [
        finding.file,
        finding.line,
        finding.message.split(':')[0],
      ]),
    ).toEqual([
      ['wit/world.wit', 5, 'import wasmcloud'],
      ['wit/world.wit', 6, 'import clock'],
      ['wit/world.wit', 7, 'include example'],
    ]);
  });

  test('the rule reads only what it is given and fails whatever check.lint says', async () => {
    const { root } = await fixture('binding');
    const result = await checkHostSeam(root, ['src/app.rs', 'wit/world.wit']);
    expect(result.findings.map((finding) => finding.file)).toEqual([
      'src/app.rs',
      'src/app.rs',
    ]);
    expect(result.notices).toEqual([]);
  });
});

describe('binding markers', () => {
  test('comments aside, literals and whitespace counted', () => {
    expect(
      bindingFindings('a.rs', '// wasmcloud::x\n/* wit_bindgen */\n'),
    ).toEqual([]);
    expect(
      bindingFindings('a.rs', 'let s = "//"; wit_bindgen::x();').map(
        (finding) => finding.line,
      ),
    ).toEqual([1]);
    expect(
      bindingFindings('a.rs', 'let c = \'"\'; let s = "wasmcloud:nats";'),
    ).toHaveLength(1);
    for (const line of ['generate ! ( x )', 'generate![x]', 'x::generate!{}'])
      expect(bindingFindings('a.rs', line)).toHaveLength(1);
    expect(
      bindingFindings('a.rs', 'fn generate() {} let g = generate();'),
    ).toEqual([]);
  });

  test('one finding per line, the most specific marker named', () => {
    const findings = bindingFindings(
      'a.rs',
      'use wasmcloud::nats; wit_bindgen::generate!({});\n',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toStartWith('names wasmcloud::');
  });
});

describe('world imports', () => {
  test('wasi: and the listed host interfaces pass, a local use passes', () => {
    expect(allowedImport('wasi:http/types@0.3.2')).toBe(true);
    expect(allowedImport('wasmcloud:postgres/query@0.1.0')).toBe(true);
    expect(allowedImport('wasmcloud:secrets/store')).toBe(false);
    expect(
      worldFindings(
        'wit/world.wit',
        'package a:b;\ninterface i { use types.{t}; }\nworld w { import i; }\n',
      ).map((finding) => finding.message.split(':')[0]),
    ).toEqual(['import i']);
  });
});
