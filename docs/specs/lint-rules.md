---
type: spec
title: Lint rules
status: accepted
date: 2026-12-02
---

# Lint rules

This spec says which lint rules the shared config `@nielshen/loopfactory/oxlint` switches on and how every
own rule behaves. An implementer builds the rules from this document alone. The reasons for the
tools are in [ADR 0003](../decisions/0003-oxlint-oxfmt-knip.md); how a repo inherits, loosens and
baselines the rules is in [the plan, section 4](../plan/coding-standards.md).

Conventions used below:

- Every rule runs as an error. CI allows zero warnings.
- "Top-level" means a direct child of the file's statement list.
- "Fix" says whether the rule offers an automatic fix and when it must not.
- Own rules carry the prefix `loopfactory/` and live in one Oxlint JS plugin.

## 1. Decisions that shape the set

| Point | Decision |
|---|---|
| Strict type rules (`no-unsafe-*`, `no-explicit-any`, `no-deprecated`, `no-unnecessary-condition`) | On from the first release. An existing repo records its violations in the baseline instead of switching them off |
| `switch` statements | Banned (3.7) |
| Enums | Banned (3.6) |
| Step-down order | On for functions and for types (3.1, 3.2) |
| Import statement order | Done by the formatter if it can express the grouping of 3.3; otherwise by the own rule `import-groups` |
| A rule that forces a fixed local alias for chosen imports | Not adopted |
| `null` | `unicorn/no-null` on; loosened per file group where data carries `null` |

## 2. Public Oxlint rules

Rule ids are Oxlint's. The `correctness` category is on as a whole, and type-aware linting is
enabled so the type-aware groups work.

### 2.1 Promises and async code (type-aware)

`typescript/no-floating-promises` (a promise discarded with `void` is reported too),
`typescript/no-misused-promises`, `typescript/require-await`, `typescript/return-await` (required
inside `try`/`catch`, where it changes behaviour), `typescript/prefer-promise-reject-errors`,
`prefer-promise-reject-errors`, `no-async-promise-executor`, `promise/catch-or-return`,
`promise/no-multiple-resolved`, `promise/no-return-in-finally`, `promise/no-callback-in-promise`,
`promise/spec-only`.

Purpose: a promise nobody awaits fails silently, and that is the commonest quiet bug in server
code.

### 2.2 Honest types (type-aware)

`typescript/no-explicit-any`, the `typescript/no-unsafe-*` family (argument, assignment, call,
member-access, return), `typescript/no-unsafe-function-type`, `typescript/no-deprecated`,
`typescript/no-unnecessary-condition`, `typescript/no-unnecessary-type-assertion`,
`typescript/no-unnecessary-type-arguments`, `typescript/no-unnecessary-type-conversion`,
`typescript/no-unnecessary-type-constraint`, `typescript/no-unnecessary-template-expression`,
`typescript/no-base-to-string`, `typescript/restrict-plus-operands`, `typescript/only-throw-error`,
`typescript/require-array-sort-compare`, `typescript/no-misused-spread`,
`typescript/no-non-null-assertion`, `typescript/no-confusing-non-null-assertion`,
`typescript/no-non-null-asserted-nullish-coalescing`,
`typescript/non-nullable-type-assertion-style`, `typescript/no-empty-object-type`,
`typescript/ban-ts-comment`, `typescript/prefer-ts-expect-error`,
`typescript/no-useless-default-assignment`, `typescript/no-for-in-array`.

Purpose: the compiler can only vouch for code that does not step around it. Switching these on
late is costly, so they are on from the start.

### 2.3 Modules

`import/no-default-export`, `import/no-mutable-exports`, `import/first`,
`import/newline-after-import`, `import/no-duplicates`, `import/consistent-type-specifier-style`
(top-level `import type`), `typescript/consistent-type-imports`, `import/export`, `import/named`,
`import/no-absolute-path`, `import/no-self-import`, `import/no-cycle`, `import/no-amd`,
`import/no-commonjs`, `import/no-dynamic-require`, `typescript/no-require-imports`,
`typescript/no-var-requires`, `node/no-new-require`, `node/no-exports-assign`,
`unicorn/prefer-node-protocol`, `sort-imports` (only the member order inside one import; the
statement order is 3.3), `no-restricted-imports` (2.9).

Purpose: one module style (ESM, named exports, explicit type imports) keeps refactors and bundling
predictable.

Two notes. Config files that a tool loads through a default export (`*.config.ts`) are exempt from
`no-default-export` by an override in the base. `import/no-cycle` is costly on large graphs; the
step 2 measurement decides whether it stays in the base or becomes opt-in.

### 2.4 One way to write TypeScript

`typescript/consistent-type-definitions` (interfaces), `typescript/array-type`,
`typescript/consistent-indexed-object-style`, `typescript/consistent-type-assertions`,
`typescript/consistent-generic-constructors`, `typescript/no-inferrable-types`,
`typescript/prefer-function-type`, `typescript/adjacent-overload-signatures`,
`typescript/class-literal-property-style`, `typescript/related-getter-setter-pairs`,
`typescript/explicit-member-accessibility` (a written `public` is redundant and reported),
`typescript/no-namespace`, `typescript/no-extraneous-class`,
`typescript/no-unnecessary-parameter-property-assignment`, `typescript/ban-tslint-comment`,
`typescript/dot-notation`.

Purpose: when each construct has one spelling, a diff shows a change in behaviour and nothing
else.

### 2.5 Current language and library features

`typescript/prefer-optional-chain`, `typescript/prefer-includes`, `typescript/prefer-find`,
`typescript/prefer-for-of`, `typescript/prefer-string-starts-ends-with`,
`typescript/prefer-regexp-exec`, `unicorn/prefer-at`, `unicorn/prefer-array-find`,
`unicorn/prefer-blob-reading-methods`, `unicorn/prefer-prototype-methods`, `prefer-spread`,
`prefer-rest-params`, `object-shorthand`, `prefer-arrow-callback`, `prefer-const`, `no-var`,
`func-style` (declarations; arrow functions stay allowed), `no-restricted-globals` (the
browser-only name of the global object is banned in favour of `globalThis`, so the same code runs
in Bun and in tests).

Purpose: cheap, mechanical and mostly fixable.

### 2.6 Pointless or suspicious code

Core: `no-useless-rename`, `no-useless-call`, `no-useless-concat`, `no-useless-constructor`,
`no-useless-assignment`, `no-extra-bind`, `no-empty`, `no-empty-function`, `no-self-compare`,
`no-unmodified-loop-condition`, `no-unreachable-loop`, `no-loop-func`, `no-inner-declarations`,
`no-constructor-return`, `no-new`, `no-new-wrappers`, `no-object-constructor`,
`no-array-constructor`, `no-proto`, `no-extend-native`, `no-implied-eval`, `no-throw-literal`,
`preserve-caught-error`, `no-unexpected-multiline`, `no-prototype-builtins`, `guard-for-in`,
`no-regex-spaces`,
`array-callback-return`, `block-scoped-var`, `accessor-pairs`, `symbol-description`, `radix`,
`eqeqeq`, `no-eq-null`, `max-nested-callbacks`, `max-lines` (800).

Oxc: `oxc/approx-constant`, `oxc/bad-bitwise-operator`, `oxc/misrefactored-assign-op`,
`oxc/double-comparisons`, `oxc/no-this-in-exported-function`.

Unicorn: `unicorn/no-null`, `unicorn/no-empty-file`, `unicorn/no-useless-spread`,
`unicorn/no-useless-fallback-in-spread`, `unicorn/no-useless-length-check`,
`unicorn/no-useless-iterator-to-array`, `unicorn/no-useless-error-capture-stack-trace`,
`unicorn/no-unnecessary-array-flat-depth`, `unicorn/no-magic-array-flat-depth`,
`unicorn/no-array-fill-with-reference-type`, `unicorn/no-confusing-array-with`,
`unicorn/no-instanceof-array`, `unicorn/no-negation-in-equality-check`,
`unicorn/no-accessor-recursion`, `unicorn/no-thenable`, `unicorn/no-this-assignment`,
`unicorn/no-static-only-class`, `unicorn/no-unreadable-iife`, `unicorn/consistent-assert`,
`unicorn/consistent-empty-array-spread`, `unicorn/no-new-buffer`, `unicorn/no-document-cookie`,
`unicorn/require-post-message-target-origin`, `unicorn/no-abusive-eslint-disable`.

Node: `node/handle-callback-err`.

Purpose: each rule catches a real class of bug or dead code and almost never fires wrongly.

### 2.7 Unused code

`no-unused-vars`, set so that every argument and every caught error is checked and the siblings
of a rest element are ignored. A single leading underscore is the one way to mark a variable,
argument, array hole or caught error as deliberately unused. The compiler flags `noUnusedLocals`
and `noUnusedParameters` back this up. Unused files, exports and dependencies are knip's job.

Purpose: one visible marker instead of scattered disable comments.

### 2.8 Tests (preset `tests`, applied to test files only)

From the test plugin that fits the runner: one consistent name for the test function, a valid
`expect`, no `expect` inside a condition, no two tests with the same title, at least one `expect`
per test, no `expect` outside a test, no focused test, no disabled test. Which of the plugin's
rules apply to `bun:test` is settled in the step 2 spike: none do, so in `bun:test` files
`restricted-syntax` (3.14) reports `skip`, `only`, `todo`, `if`, `skipIf` and `todoIf` on `test`,
`it` and `describe` anywhere in the callee chain (`test.skip.each`, `test.each(…).skip`,
`test['skip']`), and the runners `xit`, `xtest`, `xdescribe`, `fit` and `fdescribe`. A conditional
test that a product needs (a platform-only case) is loosened with a reason. Inside test files
`typescript/no-non-null-assertion` and `typescript/require-await` are off, and the step-down rule
for functions does not apply. Commented-out tests are not reported.

Purpose: tests are written differently from product code, but a focused test must never reach
`main`.

### 2.9 Restricted imports

`no-restricted-imports` carries project policy. Each entry has a message that names what to use
instead. The base ships no concrete list; the `restrict` helper offers these patterns:

- product code may not import from test-helper or mock directories;
- a large library with a barrel entry: deep imports only, type-only imports from the barrel stay
  allowed;
- a deep-clone helper: use the built-in `structuredClone`;
- a library component that the project wraps: import the wrapper;
- an infrastructure client (database, cache, queue): only its owning package may import it;
- a library's default export where a named one exists: import the named one.

Oxlint overrides replace a rule's options, they do not merge them. An override that sets this rule
for a workspace or for test files would silently drop the base list, so the helper always emits
the base entries again, and 3.13 tests it.

### 2.10 Off on purpose

- Enum rules (`oxc/no-const-enum`, `typescript/no-mixed-enums`,
  `typescript/prefer-enum-initializers`, `typescript/prefer-literal-enum-member`,
  `typescript/no-unsafe-enum-comparison`): pointless once enums are banned.
- Switch rules (`no-case-declarations`, `no-fallthrough`, `unicorn/no-useless-switch-case`):
  pointless once `switch` is banned.
- `no-use-before-define`: step-down order requires use before definition. Oxlint 1.96 has no
  `typescript/` twin of this rule; its core rule covers TypeScript too.

### 2.11 React (preset `react`, opt-in)

`react/function-component-definition` (a named component is a function declaration),
`react-hooks/rules-of-hooks`, the purity rules derived from the React compiler (`react/purity`,
`react/refs`, `react/immutability`, `react/set-state-in-render`, `react/set-state-in-effect`,
`react/static-components`, `react/no-deriving-state-in-effects`), `react/no-danger`,
`react/jsx-no-script-url`, `react/jsx-no-target-blank`, `react/no-unstable-nested-components`,
`react/self-closing-comp`, `react/no-unknown-property`, `react/prefer-function-component`.

A repo that uses the React compiler may run its lint pass separately: its own config with only the
compiler rules, zero warnings, no cache.

### 2.12 Web (preset `web`)

`web()` is a complete root config for a browser project, such as a wasm app's `web/`: everything
`lintConfig()` gives, plus the rules below. It takes the options of `lintConfig()`, and two more:
`files`, the files that get the React and `jsx-a11y` rules (default every `.ts` and `.tsx` file,
since hooks live in `.ts` files too), and `castFree`, the zone without type assertions. A
`loosen()` without files reaches the rules the preset sets per file group too, except where the
preset switches a rule off (test files keep their exemption from `max-lines-per-function`).

- **React**, on top of the `react` preset (2.11): `react/exhaustive-deps`, `react/jsx-key`,
  `react/no-array-index-key`, `react/button-has-type`, `react/jsx-no-useless-fragment`,
  `react/no-children-prop`.
- **Accessibility**: the 31 rules of the `jsx-a11y` recommended set at the pinned Oxlint, named
  one by one; among them `anchor-is-valid`, `no-autofocus`, `click-events-have-key-events`,
  `no-static-element-interactions` and `label-has-associated-control`. The `correctness`
  category also switches on `control-has-associated-label`, `lang` and
  `no-aria-hidden-on-focusable`. `jsx-a11y/prefer-tag-over-role` is off: it would replace correct
  ARIA such as `role="status"` or `role="img"` with tags that behave differently.
- **Logging and DOM sinks**: `no-console`; `no-restricted-globals` for `window` (as in the base),
  `event`, `name` and `status`; `no-restricted-properties` for `innerHTML`, `outerHTML`,
  `insertAdjacentHTML`, `document.write` and `document.writeln`.
- **No `in` on data**: `loopfactory/restricted-syntax` with `NO_IN_OPERATOR`, in test files too.
  `'constructor' in value` is true for every object, and a parsed JSON object can carry an own
  `__proto__`, so a key check with `in` lets both through. Look a key up with
  `Object.hasOwn(value, key)`, a `Set`, a `Map` or a guard helper that refuses `__proto__`,
  `constructor` and `prototype`. `Object.hasOwn` does not narrow a type, so a union is narrowed by
  a discriminant field (`value.kind === 'file'`) or a type guard helper instead of
  `'kind' in value`. A private brand check (`#field in value`) stays allowed. Base 2.2 and 2.6 add
  `typescript/no-for-in-array` and `guard-for-in` everywhere.
- **Type-aware**: `typescript/strict-boolean-expressions` with `allowString`, `allowNumber` and
  `allowNullableObject` all false, so `if (count)` and `if (user)` must say what they test;
  `typescript/no-unnecessary-boolean-literal-compare`, `typescript/prefer-nullish-coalescing`,
  `typescript/no-confusing-void-expression` (with `ignoreArrowShorthand`, so
  `onClick={() => setOpen(true)}` stays short), `typescript/no-meaningless-void-operator`,
  `typescript/unbound-method`, `typescript/promise-function-async`.
- **Complexity caps**: `max-depth` 3, `max-params` 4, `max-lines-per-function` 80 (blank lines
  and comments not counted; test files exempt), `complexity` 12.
- **Cast-free zone**: `typescript/consistent-type-assertions` with `assertionStyle: 'never'` in
  `src/api/**`, except `src/api/guards.ts`, the generated `src/api/gen/**` and test files. A
  fetch result passes a guard instead of a cast.

`BOUNDARY_RULES` names the rules a `warn` lowering must leave at `error`: `no-restricted-imports`,
`loopfactory/layer-imports`, `loopfactory/restricted-syntax`, `no-restricted-properties`,
`typescript/consistent-type-assertions` (the cast-free zone), `no-implied-eval`, `unicorn/no-document-cookie`, `react/no-danger`, `react/jsx-no-script-url`.

**Compiler flags.** `tsconfig.base.json` adds `noFallthroughCasesInSwitch`,
`allowUnreachableCode: false`, `allowUnusedLabels: false` and `erasableSyntaxOnly` (no enum,
namespace or parameter property compiles, which backs 3.6). No lint rule banned parameter
properties before, so a product that uses them fails `tsc` at the harness bump that brings this
flag: it turns them into plain fields, or sets `erasableSyntaxOnly: false` with a reason. `tsconfig.web.json` extends the base
and adds `lib` (ES and DOM), `jsx: react-jsx`, `types: []` (no Node or Bun globals in browser
code; a project adds the ones it needs), `paths` from the source root (`${configDir}/src/*`, for
the `absolute` import style) and `noPropertyAccessFromIndexSignature`. The `*` mapping tries the
source root before `node_modules`, so a file or folder under `src/` named like a package
(`src/react.ts`, `src/zod/`) shadows that package for `tsc`; name local modules so they cannot
collide. That flag stays out of the
base: it reported 852 errors in 127 files of the harness alone, where a record read through
`isRecord` is the common shape. `typescript/dot-notation` respects it.

**Cost at adoption.** All rules are syntactic or ride on the type pass the base already pays
for: on the sample below the lint run took 0.26 to 0.33 s with and without the preset. Findings
on adoption (2026-12-18), as findings in files. A rule of the preset that needs more than five
recorded exceptions in its first product by the end of the first milestone is dropped:

| Rule | Portal template (67 files) | Harness, if it were a web project |
|---|---|---|
| `typescript/strict-boolean-expressions` | 89 in 26 | 111 in 47 |
| `typescript/promise-function-async` | 45 in 20 (fix offered) | 105 in 59 |
| `max-lines-per-function` | 12 in 11 | 15 in 14 |
| `complexity` | 11 in 10 | 109 in 75 |
| `loopfactory/restricted-syntax` (`in`) | 8 in 4 | 74 in 36 |
| `react/no-array-index-key` | 6 in 4 | none |
| `max-params` | 3 in 3 | 43 in 32 |
| `typescript/no-confusing-void-expression` | 3 in 1 (58 more without `ignoreArrowShorthand`) | none |
| `no-console` | 2 in 2 | 163 in 127 (a CLI) |
| `typescript/prefer-nullish-coalescing`, `typescript/unbound-method` | 2 in 2, 2 in 1 | none |
| `react/exhaustive-deps`, one `jsx-a11y` rule | 1 each | none |
| `max-depth` | none | 22 in 14 |
| the other rules of the preset, `guard-for-in`, `typescript/no-for-in-array` | none | none |

## 3. Own rules

### 3.1 `loopfactory/step-down-types`

**Rule.** A top-level type alias or interface stands below the last top-level statement that uses
it. A file then opens with what it offers and ends with the shapes that support it.

**Fix.** None in the rule. Section 4 describes a separate fixer.

**Behaviour.**

- Checked: top-level `type` and `interface` declarations, exported or not.
- A user is any other top-level statement that names the type in a type position. What counts is
  the position of that top-level statement, not of the reference nested inside it.
- Not a use: re-exporting the type by name; a reference from inside the type's own declaration; a
  compile-time type test (3.9).
- A value that shares the type's name (a schema constant and the type inferred from it, for
  example) is a different thing and is neither a use nor confused with the type.
- A generic type parameter of the same name anywhere in the file does count as a use: the reader
  sees the name, not the scope.
- Cycles are free. Walk the dependency graph from the type to collect every statement the type
  itself needs, directly or indirectly; those statements are removed from its users. Two types
  that need each other may stand in either order.
- A type nobody uses in the file may stand anywhere.
- The report sits on the type's name and gives the line of its last user.

**Examples.**

- Invalid: `interface Slot { hour: number }` first, `export function book(slot: Slot) {}` after
  it.
- Valid: `export function book(slot: Slot) {}`, then
  `interface Slot { hour: number; room: RoomId }`, then `type RoomId = string`.
- Valid, cycle: `type Folder = { items: Entry[] }` and `type Entry = Folder | string` in either
  order.

### 3.2 `loopfactory/step-down-functions`

**Rule.** A top-level function declaration stands below every top-level function declaration of
the same file that calls it. Callers come first.

**Fix.** None in the rule; the fixer of section 4 covers it.

**Behaviour.**

- Only `function` declarations are checked, exported or not. They are hoisted, so their order
  never changes behaviour. A function held in a `const` is not hoisted and is neither checked nor
  counted as a caller.
- A caller is another top-level function declaration whose body references the function, at any
  depth. Top-level expression statements and variable initialisers are not callers: a call such as
  `main()` at the end of a script may stay there.
- Functions in a call cycle (direct or mutual recursion) may stand in any order among themselves.
- A function with no caller in the file may stand anywhere.
- Test files are exempt.
- The report sits on the function's name and gives the line of its last caller.

**Examples.**

- Invalid: `function toCents(x: number) {}` above `export function total() { return toCents(1) }`.
- Valid: `export function total() { return toCents(1) }` above `function toCents(x: number) {}`.
- Valid, cycle: `function isEven(n) { return n === 0 || isOdd(n - 1) }` and
  `function isOdd(n) { return n !== 0 && isEven(n - 1) }` in either order.
- Valid: `const helper = () => 1` above the function that calls it.

### 3.3 `loopfactory/import-groups`

Built only if the formatter cannot express this order.

**Rule.** Import statements stand in groups, sorted alphabetically inside each group, with no
blank line between two imports.

**Group order** (an option; this is the default): runtime built-ins (a `node:` specifier or a bare
built-in name), external packages, parent-relative paths, sibling-relative paths, the directory
index, other absolute filesystem paths, and last the project-internal absolute imports. A
specifier is project-internal when its first segment is a top-level directory of the workspace's
source root; that list is read from the filesystem, not configured.

**Order inside a group.** Case-insensitive, compared segment by segment, so a path that is the
prefix of another comes first.

**Behaviour.**

- An import without bindings (a side-effect import) has no rank, is never moved and does not count
  as a blank line.
- If anything other than a binding import stands between the first and the last ranked import, the
  rule reports and offers no fix: moving an import across it could change the evaluation order.
- Only the first misplaced import of a file is reported, with the place where it belongs.
- A blank line between two imports is reported.

**Fix.** Statements are exchanged as text, each with its comments: the comment lines directly
above it with no blank line between, and a trailing comment on its line. A comment block that
opens the file (licence header, environment pragma, file-wide lint directive) stays. A lint
directive that opens or closes a range stays; one that applies to the next line moves with its
import. A blank line is fixed by joining the two imports with a single newline.

**Examples.**

- Valid: `node:fs`, `yaml`, `../config`, `./parse`, `orders/total`.
- Invalid: `orders/total` above `./parse`.
- Invalid: a blank line between `yaml` and `./parse`.
- Invalid, no fix: `import './polyfill'` between two misordered binding imports.

### 3.4 `loopfactory/local-import-style`

**Rule.** A workspace picks one of two modes. `absolute`: files under the source root import local
modules by their path from the source root (resolved by a path mapping); meant for applications.
`relative`: local modules are imported by relative path; meant for libraries, which must work when
consumed from elsewhere.

**Fix.** Yes, except where noted. The original quote character is kept.

**Behaviour, absolute mode.**

- Applies only to files under the workspace's source root.
- A relative specifier becomes the path from the source root, with forward slashes.
- A relative specifier that leaves the source root is reported without a fix.

**Behaviour, relative mode.**

- A bare specifier is a local import only if it resolves to an existing file under the source root
  (tried as written, with the usual TypeScript, JavaScript and JSON extensions, with a written
  `.js` standing for its `.ts` twin, and as a directory with an index file). Scoped names, `node:`
  specifiers and relative specifiers are never local.
- It becomes the path from the importing file, with a leading `./` where needed.
- No fix when the first segment also names an installed package or a runtime built-in: the
  specifier is ambiguous, so it is reported for a hand rewrite.

**Both modes** cover static imports, dynamic imports with a string literal, and re-exports that
name a source. Scripts under the source root that are copied and run elsewhere need relative
imports even in absolute mode; they are exempted by a glob option.

**Examples.**

- Absolute, invalid: in `src/cart/sum.ts`, `import { clamp } from '../num/clamp'`; fixed to
  `num/clamp`.
- Absolute, invalid, no fix: in `src/main.ts`, `import env from '../scripts/env'`.
- Relative, invalid: in `src/geo/area.ts`, `import { PI2 } from 'geo/consts'` while
  `src/geo/consts.ts` exists; fixed to `./consts`.

### 3.5 `loopfactory/layer-imports`

**Rule.** A file belongs to a layer, named by the first directory under the source root. An
option maps each layer to the layers it must not import.

**Fix.** None.

**Behaviour.**

- Files in no configured layer, and files outside the source root, are ignored.
- An import targets a layer when the first segment of its specifier equals the layer's name, or
  when it names a workspace package that a second option maps to a layer.
- Whole segments are compared: a specifier that only begins with the same letters as a layer is
  not that layer.
- Test files are checked like any other file.
- The message names where shared code belongs.

A product with finer boundaries than layers uses the `zone` helper (restricted import patterns per
file group) beside this rule.

**Examples** (option: `view` may not import `sim`, `sim` may not import `view`, `common` may
import neither):

- Invalid: `src/view/Hud.ts` imports `sim/step`.
- Valid: `src/view/Hud.ts` imports `common/units`.
- Valid: `src/view/Hud.ts` imports `simple-format` (only looks alike).

### 3.6 `loopfactory/ban-enum`

**Rule.** No `enum` declaration: plain, `const` or ambient.

**Fix.** None.

**Reason.** A union of literals, or an `as const` object with a union derived from it, is checked
structurally, costs nothing at runtime and can be removed by a bundler. An enum is nominal and
emits code.

**Examples.** Invalid: `enum Tier { Free, Paid }`. Valid: `type Tier = 'free' | 'paid'`. Valid:
`const tiers = ['free', 'paid'] as const`.

### 3.7 `loopfactory/ban-switch`

**Rule.** No `switch` statement.

**Fix.** None.

**Reason.** Cases fall through unless stopped, share one scope, and the statement yields no value.
A lookup object, early returns or `if`/`else` say the same thing more plainly. Exhaustiveness is
kept: a lookup object written with `satisfies Record<Union, …>` makes the compiler report a
missing member.

**Examples.**

- Invalid: `switch (unit) { case 'km': return 1000; case 'm': return 1 }`.
- Valid: `const metresPerUnit = { km: 1000, m: 1 } satisfies Record<Unit, number>`.
- Valid: `if (unit === 'km') return 1000`.

### 3.8 `loopfactory/blank-line-after-function`

**Rule.** A function declaration is followed by an empty line when another statement follows it
in the same statement list.

**Fix.** Yes: insert the empty line.

**Behaviour.**

- Statement lists are the file body, blocks, static blocks, case bodies and namespace bodies.
- Exported function declarations are included.
- An overload signature has no body and is not a function declaration for this rule. A run of
  overloads and their implementation stays together; the empty line belongs after the
  implementation.
- A comment directly above the next statement belongs to that statement, so a comment on the very
  next line does not count as separation.
- The last statement of a list needs nothing after it.

**Examples.**

- Invalid: `function open() {}` directly followed by `export function close() {}`.
- Valid: two overload signatures and the implementation on consecutive lines, then an empty line.
- Invalid: `function open() {}`, then `// closes it` on the next line, then a statement.

### 3.9 `loopfactory/type-tests-last`

**Concept.** A type test is a type alias whose name matches a configurable marker (default: the
prefix `Assert` followed by a capital letter, a digit or nothing). Its body is an assertion the
compiler evaluates, for example that a type inferred from a schema equals a written interface.
Type tests cost nothing at runtime and are checked by the type check; they are tests, so they
stand at the end of the file.

**Rule.** No type test stands above a top-level statement that is not a type test.

**Fix.** Every misplaced type test moves to the end of the file, in the original order, in front
of the type tests that already close the file. Comment lines directly above a moved test move with
it; a comment separated by an empty line stays. The fix is attached to the first report only, so
one pass moves all of them.

**Examples.**

- Invalid: `type AssertUser = Expect<Equal<User, ParsedUser>>` above
  `export const userSchema = …`.
- Valid: the same alias as the last statement of the file.
- Valid: three type tests in a row at the end.

### 3.10 `loopfactory/normalized-import-paths`

Built only if Oxlint's import plugin has no native equivalent at build time.

**Rule.** A relative specifier is written in its shortest form: `.` and `..` segments are
resolved, a trailing slash is dropped, a leading `./` is kept for sibling paths.

**Fix.** Yes.

**Behaviour.** Covers static imports, dynamic imports with a literal, and re-exports. Specifiers
that are not relative are ignored. Shortening that needs the resolver (a `../x` that leads back
into the current directory) is out of scope. A trailing slash that chooses a directory index while
a file of the same name also exists (`x.ts` beside `x/index.ts`) is reported without a fix.

**Examples.** Invalid: `./io/../text/trim`, fixed to `./text/trim`. Invalid: `./panels/`, fixed to
`./panels`. Valid: `../common/time`.

### 3.11 `loopfactory/declared-dependencies`

Dropped if the step 2 spike shows that knip reports the same finding well enough.

**Rule.** A package that a file imports is declared in the nearest manifest above that file. Any
kind of dependency entry counts.

**Fix.** None.

**Reason.** In a workspace install, hoisting lets an undeclared import work locally and fail in an
isolated install or after publishing.

**Behaviour.**

- The package name is the first segment of the specifier, or the first two for a scoped name.
- Exempt: type-only imports and type-only re-exports; built-ins; relative and absolute paths; a
  bare specifier that resolves into the workspace's own source root.
- A package that is installed nowhere up the directory tree is skipped: the import is broken and
  the type check reports it.
- Manifest lookups are cached per directory.
- Option `production`: a glob of product files that may not import packages declared only as
  development dependencies.

**Examples.** Invalid: `import { parse } from 'yaml'` in a workspace whose manifest lacks `yaml`
while a sibling workspace declares it. Valid: `import type { Options } from 'yaml'`. Valid:
`import { cpus } from 'node:os'`.

### 3.12 `loopfactory/static-log-message`

**Rule.** In a structured log call the first argument is a fixed message that can be searched for;
data that varies per call goes into the details object.

**Fix.** None.

**Options.** The shape of the logger: a pattern for the receiver (an identifier or a call) and the
names of the level methods. Calls on other receivers or with other method names are ignored.

**Behaviour.**

- Reported as first argument: a template literal with an interpolation, a tagged template, a
  concatenation with a non-literal part, a property or computed access, a function call.
- Accepted: a string literal; a template without interpolation; a value built only from literals
  (literals concatenated, or an array of literals joined with a literal separator), so a long
  message may span lines.
- A plain identifier is accepted: a helper that forwards its own message parameter cannot be
  checked across call sites.

**Examples.** Invalid: ``log.error(`upload ${id} failed`)``. Valid:
`log.error('Upload failed', { id })`. Valid: `log.info(['Index built.', 'Ready.'].join(' '))`.

### 3.13 `loopfactory/identifier-case`

**Rule.** Each kind of declaration has a naming format. The option is a list of entries, each with
a selector, the allowed formats, optional modifiers and an optional allowance for one leading
underscore. It is a deliberately small relative of the selector-based naming rule known from
typescript-eslint, which Oxlint does not offer. Unknown options are rejected, so an unsupported
config fails loudly.

**Fix.** None.

**Selectors.** Single kinds: variable, function, parameter, parameter property, classic accessor,
auto accessor, class method, object-literal method, type method, class property, object-literal
property, type property, class, interface, type alias, type parameter, import. Groups: default
(everything), variable-like, member-like, type-like, method, property, accessor.

**Formats.** camelCase, PascalCase, a strict variant of each (never two capitals in a row), and
UPPER_CASE (no underscore at either end and no doubled underscore). An entry with no format
switches checking off for its selector.

**Choosing the entry.** The most specific entry that matches a name wins: a single kind before the
method and property groups, those before the other groups, those before default. Among equals, the
entry that requires more modifiers wins, then the earlier one in the config. Modifiers: private,
protected, public, and `#private`.

**Behaviour.**

- A destructuring pattern is checked binding by binding, including defaults and rest. The keys in
  the pattern are not object-literal members.
- A named import keeps the exporter's name and is not checked. A default import, a namespace
  import and an import of `default` under a local name are checked.
- A class field that holds a function counts as a method; a property signature of function type
  counts as a type method. A getter or setter in an object literal counts as an object-literal
  method, so it follows the object keys.
- A variable may also be PascalCase when a top-level type alias or interface of the same name
  stands in the file: the schema constant and the type inferred from it of 3.1.
- Computed keys are skipped. A name that needs quotes fits no format, so it is reported unless its
  selector is switched off.
- Where the underscore allowance is set, one leading underscore is removed before the check. A
  trailing underscore is never allowed.

**Default convention.** Default: camelCase. Variables: camelCase or UPPER_CASE, underscore
allowed (PascalCase beside a type of the same name, see above). Parameters: camelCase, underscore allowed. Functions: camelCase or PascalCase
(components). Default and namespace imports: camelCase or PascalCase. Type-like: PascalCase.
Object-literal keys: not checked (wire formats, headers).

**Examples.**

- Invalid: `const retry_count = 0`.
- Valid: `const TIMEOUT_MS = 500`; `function skip(_event: Event) {}`;
  `import * as path from 'node:path'`.
- Invalid under strict camelCase: `const readHTTPBody = 1`.

### 3.14 `loopfactory/restricted-syntax`

**Rule.** Reports every node that matches one of the configured selectors, with the message given
for that selector. It exists because the core rule of this kind cannot be loaded into Oxlint as a
plugin.

**Fix.** None.

**Options.** A list of `{ selector, message }`. The base ships none; products add their own (for
example a `catch` clause without a binding, or assigning markup to a frame's inline document).
The shared config exports one, `NO_IN_OPERATOR`, which `web()` switches on (2.12).

### 3.15 Config test for restricted imports

Not a lint rule but a test over the config files, shipped so a product can run it. For every
workspace config it asserts that a forbidden import is still reported in a source file and in a
test file, that the layer rule still fires where layers are configured, and that every override of
`no-restricted-imports` contains all base entries.

### 3.16 Shared helpers

- **Source root.** The nearest directory above a file that holds a manifest; its `src` child is
  the source root. A file outside it has none. Cached per directory.
- **Module specifier visitor.** One listener that passes every string-literal module specifier to
  a callback: static imports, dynamic imports, re-export-all, and named re-exports with a source.
- **Quote-preserving rewrite.** Replaces a specifier and keeps its quote character.
- **Rule test harness.** Writes a temporary project (manifest, a config with one rule, fixture
  files), runs the real Oxlint binary with JSON output (and with `--fix` for fixer tests) and
  returns the sorted messages or the fixed file. Rules are therefore tested through the same
  plugin API that runs them in use.

## 4. The step-down fixer and the move-only verifier

Bringing an existing file into step-down order means moving declarations. The fixer does that, and
a verifier proves that nothing except movement happened.

### 4.1 The fixer: `loopfactory step-down-fix`

1. Take the files that have step-down entries in `lint-baseline.json` and keep a copy of each
   file's text.
2. Repeat up to a small number of passes: run Oxlint with JSON output and only the two step-down
   rules on the remaining files, and collect per file the reports (name, its line, the line of its
   last user). In each reported file move the reported declarations (4.2) and write the file. A
   file without reports is finished. Moving one declaration can put another out of order, which is
   why this repeats.
3. A file that still has reports after the last pass, or in which a move raised an error, has
   failed.
4. Run the move-only comparison (4.3) for every changed file against its copy.
5. Restore every failed or rejected file from its copy and leave its baseline entries in place.
   Remove the entries of the files that passed.
6. Print per file whether it was fixed (and what moved) or kept (and why), and the next steps:
   format, run `check`, run the verifier over the branch (4.4).

### 4.2 Cutting a file into items

Parse the file (JSX enabled by extension) and cut it into top-level items that together cover
every non-whitespace character exactly once. If they do not, abort the file.

- **Kinds.** `type` (a type alias or interface), `function` (a function declaration, also when
  exported or default-exported), `fixed` (everything else: imports, variables, classes,
  expressions, a hashbang, directives).
- **Overloads.** Consecutive overload signatures of one name and the implementation that follows
  form one item, and that item is `fixed`, so nothing lands between them.
- **Comments.** A comment after a statement on the same line belongs to it. A run of comment lines
  directly above a statement, with no empty line anywhere between, belongs to it, except above the
  first statement: a run there (licence header, pragmas such as `@jsxImportSource` or
  `@ts-nocheck`) is a `fixed` item, so it never travels with a moved declaration. Any other run of
  comments is a `fixed` item of its own, so a section heading stays where it is.
- **Lint directives.** A file with an `oxlint-` or `eslint-` directive that opens or closes a
  range (not one for the next line), outside the comments before the first statement, is not
  changed: moving a declaration across the range would change what is linted. The fixer keeps
  the file and says why.
- **Moving.** Take the item out, find the item of its last user and insert it directly below, but
  after any items already placed there that stood before it originally. Moved items keep their
  original order among themselves.
- **Whitespace.** An item that keeps its former upper neighbour keeps the whitespace between them.
  Otherwise one empty line separates them. The end of the file after the last item is kept.

### 4.3 The comparison: "only moved"

Cut the text before and after into items (4.2) and compare.

- **Fixed items** must appear in the same order with the same text, comments included, and in the
  same role: a directive (`'use client'`, `'use strict'`) that became a plain expression statement
  is a difference. The first difference is reported.
- **Movable items** (types and function declarations; both are hoisted, so their position has no
  effect at runtime) must form the same multiset of texts on both sides. Each surplus is reported
  as changed or removed, or as changed or added. A comment that lost its declaration therefore
  shows up as a change. Movable items that share a name keep their order: in a script file the
  last of two function declarations of one name wins.
- A file with a lint directive range (4.2) in which anything moved is a problem: the move is not
  verified.
- **Naming what moved.** Compute a common subsequence of item texts with the greatest weight,
  where keeping a `fixed` item in place weighs more than any number of functions, and a function
  more than any number of types. Items of the new text outside that subsequence are reported as
  moved. This names the declarations that went down, not the function they passed.
- An error while parsing or cutting is a problem, never a pass.

### 4.4 The verifier: `loopfactory moved-only`

Compares every file changed on the branch against the merge base with a configurable base branch,
and includes untracked files. Files that are not source code are listed as unchecked; with
`--strict` they are problems, except `lint-baseline.json`. A source file that was added, deleted
or changed type is a problem; renames are not detected, so a renamed file counts as deleted and
added. A modified source file goes through
4.3. It prints one line per file and a summary and exits non-zero on any problem. It is useful for
reviewing any mechanical move-only refactor, not only the fixer's.

## 5. Practices around the rules

| Practice | In loopfactory |
|---|---|
| Fix locally, only check in CI | `loopfactory check --fix` formats and applies lint fixes; CI runs `check` without it |
| Format, lint and type check side by side | `check` runs them concurrently and reports each exit code; no mode exits zero on failure |
| Reports a machine can read | `check` can write SARIF and GitHub annotations beside the human output; report files are ignored by the formatter and by git |
| Type checks per environment | A repo with browser and server code runs one `--noEmit` pass per `lib` set, with incremental build info in a cache directory |
| Compiler strictness | The flags of `@nielshen/loopfactory/tsconfig.base.json` ([plan, section 4.2](../plan/coding-standards.md#42-the-exports)); a source-root path mapping in absolute mode (3.4) |
| Rules tested through the real binary | 3.16; run under `bun test` with a generous timeout per case |
| A fixed timezone for tests | The test stage runs with UTC |
| Editor basics | `.editorconfig` (LF, final newline, UTF-8); an example settings file (format on save with oxfmt, lint fixes on explicit save, type-aware linting); recommended extensions for Oxc, Bun and EditorConfig |
| One ignore list | Build output, caches, coverage, snapshots and report files, shared by linter and formatter |
