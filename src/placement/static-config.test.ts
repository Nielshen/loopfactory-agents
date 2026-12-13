import { describe, expect, test } from 'bun:test';
import { UNKNOWN, staticConfig } from './static-config.ts';

describe('staticConfig', () => {
  test('reads literals, defineConfig, project and shape calls', () => {
    const source = `import { defineConfig, project, shape } from '@nielshen/loopfactory/shape';
export default defineConfig({
  product: { summary: \`The shop\`, domain: 'shop', 'dataBoundary': 'public', owner: 'octo', neverHost: false },
  projects: [project('shop', shape('bun-web')), project('admin', shape('bun-web'), { path: 'apps/admin' })],
  contextBudget: 6300,
} satisfies object);
`;
    expect(staticConfig(source)).toEqual({
      product: {
        summary: 'The shop',
        domain: 'shop',
        dataBoundary: 'public',
        owner: 'octo',
        neverHost: false,
      },
      projects: [
        { name: 'shop', shape: 'bun-web', path: '.', stages: {} },
        { name: 'admin', shape: 'bun-web', path: 'apps/admin', stages: {} },
      ],
      contextBudget: 6300,
    });
  });

  test('anything computed reads as unknown, never run', () => {
    const source = `const owner = process.env.USER;
export default {
  product: { summary: \`\${owner}\`, owner, domain: compute(), ...extra },
  projects: [project(name, shape('bun-web'))],
};
`;
    expect(staticConfig(source)).toEqual({
      product: UNKNOWN,
      projects: [UNKNOWN],
    });
  });

  test('no default object or a parse error gives nothing', () => {
    expect(staticConfig('export default 3;')).toBeUndefined();
    expect(staticConfig('export const x = {};')).toBeUndefined();
    expect(staticConfig('export default {')).toBeUndefined();
  });
});
