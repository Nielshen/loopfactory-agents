/**
 * One promptfoo result as one run of a record: pass, the failed checks, and
 * whether the run counts at all. Kept apart from `run.ts` so it is tested
 * without promptfoo.
 */

/** promptfoo's `ResultFailureReason.ERROR`; `ASSERT` (1) is a failed check. */
const FAILURE_ERROR = 2;

export function normalize(
  result: EvaluateResult,
  answer: string | undefined,
): RunOutcome {
  const components = result.gradingResult?.componentResults ?? [];
  const failing = components.filter((component) => !component.pass);
  const failed = failing.map(
    (component) => component.assertion?.metric ?? 'check',
  );
  const messages = failing.map(
    (component) => component.reason ?? component.assertion?.metric ?? 'check',
  );
  const metadata = result.response?.metadata;
  const rejected = rejection(result, components.length);
  return {
    arm: result.provider?.label ?? 'unknown',
    pass: rejected === undefined && failed.length === 0,
    failed,
    ...(messages.length === 0 ? {} : { messages }),
    ...(rejected === undefined ? {} : { rejected }),
    ...(typeof metadata?.numTurns === 'number'
      ? { turns: metadata.numTurns }
      : {}),
    ...(typeof result.response?.tokenUsage?.total === 'number'
      ? { tokens: result.response.tokenUsage.total }
      : {}),
    ...(typeof result.response?.cost === 'number'
      ? { costUsd: result.response.cost }
      : {}),
    answer: answer ?? '',
  };
}

/**
 * Why a run does not count: the provider failed (error, timeout, turn cap,
 * no start) or no check ran. A failed check is not a rejection; promptfoo
 * also puts the failing check's reason into `error`, so only its error
 * failure reason counts.
 */
function rejection(result: EvaluateResult, checks: number): string | undefined {
  const providerError = result.response?.error;
  if (providerError !== undefined && providerError !== '') return providerError;
  if (result.failureReason === FAILURE_ERROR)
    return result.error ?? 'error without a message';
  return checks === 0 ? 'no check ran' : undefined;
}

export interface EvaluateResult {
  readonly provider?: { readonly label?: string };
  readonly error?: string;
  readonly failureReason?: number;
  readonly response?: {
    readonly error?: string;
    readonly sessionId?: string;
    readonly cost?: number;
    readonly tokenUsage?: { readonly total?: number };
    readonly metadata?: { readonly numTurns?: number };
  };
  readonly gradingResult?: {
    readonly componentResults?: readonly {
      readonly pass: boolean;
      readonly assertion?: { readonly metric?: string };
      /** `run-check.ts`'s reason: `<check>: exit <n>: <its output>`. */
      readonly reason?: string;
    }[];
  } | null;
}

/** One run, as `src/eval.ts` reads it back. */
export interface RunOutcome {
  readonly arm: string;
  readonly pass: boolean;
  readonly failed: readonly string[];
  /** Each failed check's message, in the order of `failed`. */
  readonly messages?: readonly string[];
  readonly rejected?: string;
  readonly turns?: number;
  readonly tokens?: number;
  readonly costUsd?: number;
  readonly answer: string;
}
