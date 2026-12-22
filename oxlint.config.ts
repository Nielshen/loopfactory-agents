import { NAMING_CONVENTION, lintConfig, loosen } from './config/oxlint.ts';

export default lintConfig({
  ignore: ['src/**/fixtures/**', 'shapes/**'],
  loosened: [
    loosen('ignorePatterns', 'off', {
      files: ['src/**/fixtures/**', 'shapes/**'],
      reason:
        'fixtures break rules on purpose, and a shape is linted in the app made from it',
    }),
    loosen('unicorn/no-null', 'off', {
      files: ['src/review-external/agent.ts'],
      reason:
        'the Agent SDK spells a boolean CLI flag (--strict-mcp-config) as null in extraArgs',
    }),
    loosen('unicorn/no-null', 'off', {
      files: ['src/issues.ts', 'src/issues.test.ts'],
      reason: 'the GitHub issues API clears a milestone only with null',
    }),
    loosen('loopfactory/restricted-syntax', 'off', {
      files: ['src/review-external.test.ts'],
      reason:
        'the sandbox case runs only where a container runtime is ready (macOS, or LOOPFACTORY_SANDBOX_TEST=1)',
    }),
    loosen('unicorn/no-null', 'off', {
      files: ['src/review/**'],
      reason:
        'answers.jsonl stores an unpicked favourite as null, and the page works with DOM and RegExp results that are null',
    }),
    loosen('loopfactory/restricted-syntax', 'off', {
      files: ['src/acceptance/web.test.ts'],
      reason:
        "the browser case runs only where Playwright's Chromium is installed (acceptance runs locally; CI has no browser), or when LOOPFACTORY_BROWSER=1 demands it",
    }),
    loosen('loopfactory/restricted-syntax', 'off', {
      files: ['src/new-app.test.ts'],
      reason:
        "the first acceptance suite of a new app runs only where Playwright's Chromium is installed (acceptance runs locally; CI has no browser), or when LOOPFACTORY_BROWSER=1 demands it",
    }),
    loosen('loopfactory/restricted-syntax', 'off', {
      files: ['src/check/curated-deps.test.ts'],
      reason:
        'the cases that run the real cargo metadata are skipped where cargo is not on the PATH',
    }),
    loosen('loopfactory/restricted-syntax', 'off', {
      files: [
        'src/toolchains/rust-wasm.test.ts',
        'src/toolchains/rust-wasm-lists.test.ts',
      ],
      reason:
        'the rust-wasm fixture runs only where the pinned Rust toolchain and the cargo tools are installed (CI installs no Rust yet), or when LOOPFACTORY_RUST=1 demands it',
    }),
    loosen('loopfactory/restricted-syntax', 'off', {
      files: ['src/kit-template.test.ts'],
      reason:
        'the fetch of the real kit pin reaches GitHub, so it runs only when LOOPFACTORY_NETWORK=1 asks for it; the local-repo cases always run',
    }),
    loosen('loopfactory/restricted-syntax', 'off', {
      files: ['src/check/crate-layers.test.ts'],
      reason:
        'the fixture workspaces need cargo metadata, so they run only where cargo works (CI installs no Rust yet), or when LOOPFACTORY_RUST=1 demands it',
    }),
    loosen('import/no-default-export', 'off', {
      files: ['src/lint-rules/index.ts'],
      reason: 'Oxlint loads a JS plugin through its default export',
    }),
    loosen(
      'loopfactory/identifier-case',
      [
        'error',
        [...NAMING_CONVENTION, { selector: 'typeProperty', format: [] }],
      ],
      {
        files: ['src/rulesets.ts'],
        reason: 'the GitHub API bodies spell their fields in snake_case',
      },
    ),
    loosen(
      'loopfactory/identifier-case',
      [
        'error',
        [...NAMING_CONVENTION, { selector: 'typeProperty', format: [] }],
      ],
      {
        files: ['src/eval/records.ts'],
        reason:
          'the records in evals/history.jsonl spell their fields in snake_case (docs/plan/evals.md, 9.1)',
      },
    ),
  ],
});
