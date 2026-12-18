// A product rendered from the shape rust-wasm, as `check` reads it: the
// project with its component, its budget and its interface snapshot.
export default {
  product: {
    summary: 'A fixture app',
    domain: 'testing',
    dataBoundary: 'public',
    owner: 'example',
  },
  projects: [
    {
      name: 'app',
      shape: 'rust-wasm',
      path: '.',
      stages: {},
      artifacts: [
        {
          path: 'target/wasm32-wasip2/release/app.wasm',
          maxBytes: 100_000,
          interfaceSnapshot: 'wit/app.snapshot.wit',
        },
      ],
    },
  ],
  check: { lint: 'warn' },
};
