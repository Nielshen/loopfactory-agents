/**
 * Generates the promptfoo config of one case (docs/plan/evals.md, section 9.6). It is
 * never written by hand: every value comes from the portable case core, the
 * pinned model and the arms. The result is plain data, so it is written as
 * `promptfooconfig.yaml` beside the run and works with the promptfoo CLI;
 * `evals/lib/run.ts` adds the two parts that cannot be data (the final-answer
 * hook and the check functions) before it runs it.
 *
 * Every run: a fresh copy of the fixture, the user's and project's settings
 * not loaded, Bash only inside Claude Code's sandbox with no network and no
 * way to leave it, the home folder's secret locations closed to `Bash` and
 * `Read`, no session kept, the turn cap and the tools of `case.yaml`.
 */
import { join } from 'node:path';
import type { EvalCase } from './case.ts';
import { DENIED_READS } from './isolation.ts';
import { CASES_DIR } from './targets.ts';

/** The model every run is pinned to unless `--model` says otherwise (docs/plan/evals.md, 9.3). */
export const DEFAULT_MODEL = 'claude-opus-5-5';
const PROVIDER = 'anthropic:claude-agent-sdk';

export function promptfooConfig(options: ConfigOptions): PromptfooConfig {
  const { evalCase, root } = options;
  return {
    description: `loopfactory eval ${evalCase.name}`,
    prompts: [`file://${join(root, CASES_DIR, evalCase.name, 'prompt.md')}`],
    providers: options.arms.map((arm) => ({
      id: PROVIDER,
      label: arm.label,
      config: providerConfig(evalCase, options, arm),
    })),
    tests: [
      {
        description: evalCase.name,
        assert: evalCase.checks.map((check) => ({
          type: 'javascript',
          value: `file://${join(options.libDir, 'run-check.ts')}:assert`,
          metric: check.name,
          config: { check: check.path, name: check.name },
        })),
      },
    ],
    evaluateOptions: {
      repeat: options.runs,
      maxConcurrency: 1,
      cache: false,
      showProgressBar: false,
      timeoutMs: evalCase.timeoutSeconds * 1000,
    },
    writeLatestResults: false,
    sharing: false,
  };
}

function providerConfig(
  evalCase: EvalCase,
  options: ConfigOptions,
  arm: Arm,
): ProviderConfig {
  const pluginDirs = arm.pluginDirs ?? [];
  const withPlugin = pluginDirs.length > 0;
  return {
    apiKeyRequired: false,
    model: options.model,
    max_turns: evalCase.maxTurns,
    working_dir: options.workspace,
    copy_working_dir: 'copy',
    setting_sources: [],
    tools: [...evalCase.allowedTools],
    custom_allowed_tools: [...evalCase.allowedTools],
    disallowed_tools: DENIED_READS.flatMap((path) => [
      `Read(${path})`,
      `Read(${path}/**)`,
    ]),
    permission_mode: 'default',
    persist_session: false,
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      filesystem: { denyRead: [...DENIED_READS] },
    },
    ...(evalCase.path.length === 0
      ? {}
      : {
          env: {
            PATH: [
              ...evalCase.path.map((dir) =>
                join(options.root, CASES_DIR, evalCase.name, dir),
              ),
              options.path ?? '',
            ]
              .filter((dir) => dir !== '')
              .join(':'),
          },
        }),
    ...(withPlugin
      ? { plugins: pluginDirs.map((path) => ({ type: 'local', path })) }
      : {}),
    ...(withPlugin && evalCase.allowedTools.includes('Skill')
      ? { skills: 'all' }
      : {}),
  };
}

export interface ConfigOptions {
  readonly evalCase: EvalCase;
  readonly root: string;
  /** The fixture built by `fixture.sh`; every run gets its own copy. */
  readonly workspace: string;
  /** Absolute path of `evals/lib`. */
  readonly libDir: string;
  readonly model: string;
  readonly runs: number;
  readonly arms: readonly Arm[];
  /** The runner's `PATH`, behind the case's own `path` directories. */
  readonly path?: string;
}

/**
 * `with` loads the plugins in `pluginDirs`: the root plugin, and an opt-in
 * plugin of the marketplace when the case is tagged with one of its skills
 * or agents; `without` loads none.
 */
export interface Arm {
  readonly label: 'with' | 'without';
  readonly pluginDirs?: readonly string[];
}

export interface PromptfooConfig {
  readonly description: string;
  readonly prompts: readonly string[];
  readonly providers: readonly {
    readonly id: string;
    readonly label: string;
    readonly config: ProviderConfig;
  }[];
  readonly tests: readonly {
    readonly description: string;
    readonly assert: readonly {
      readonly type: 'javascript';
      readonly value: string;
      readonly metric: string;
      readonly config: { readonly check: string; readonly name: string };
    }[];
  }[];
  readonly evaluateOptions: {
    readonly repeat: number;
    readonly maxConcurrency: number;
    readonly cache: boolean;
    readonly showProgressBar: boolean;
    readonly timeoutMs: number;
  };
  readonly writeLatestResults: boolean;
  readonly sharing: boolean;
}

type ProviderConfig = Readonly<Record<string, unknown>>;
