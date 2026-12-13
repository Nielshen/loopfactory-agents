/**
 * The own Oxlint rules, `loopfactory/*` (docs/specs/lint-rules.md, section 3),
 * as one Oxlint JS plugin. `@nielshen/loopfactory/oxlint` loads this file through
 * `jsPlugins`; Oxlint expects the plugin as the default export.
 */
import { banEnum } from './ban-enum.ts';
import { banSwitch } from './ban-switch.ts';
import { blankLineAfterFunction } from './blank-line-after-function.ts';
import { identifierCase } from './identifier-case.ts';
import { layerImports } from './layer-imports.ts';
import { localImportStyle } from './local-import-style.ts';
import { normalizedImportPaths } from './normalized-import-paths.ts';
import { restrictedSyntax } from './restricted-syntax.ts';
import type { Rule } from './rule.ts';
import { staticLogMessage } from './static-log-message.ts';
import { stepDownFunctions, stepDownTypes } from './step-down.ts';
import { typeTestsLast } from './type-tests-last.ts';

const rules: Record<string, Rule> = {
  'ban-enum': banEnum,
  'ban-switch': banSwitch,
  'blank-line-after-function': blankLineAfterFunction,
  'identifier-case': identifierCase,
  'layer-imports': layerImports,
  'local-import-style': localImportStyle,
  'normalized-import-paths': normalizedImportPaths,
  'restricted-syntax': restrictedSyntax,
  'static-log-message': staticLogMessage,
  'step-down-functions': stepDownFunctions,
  'step-down-types': stepDownTypes,
  'type-tests-last': typeTestsLast,
};

export default { meta: { name: 'loopfactory' }, rules };
