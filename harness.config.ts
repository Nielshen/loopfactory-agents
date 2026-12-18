/**
 * The harness's own `harness.config.ts` (docs/plan/layout.md, section 3).
 * Every key it leaves out takes the default of `src/harness-config.ts`.
 */
export default {
  /**
   * Characters a session costs before the first prompt: the plugin's listing
   * lines plus the fixture app's `AGENTS.md` (`loopfactory context`). Set just
   * above the total recorded in `evals/context.jsonl`; raising it is a
   * reviewed one-line diff.
   */
  contextBudget: 8350,
  /**
   * Two CI test jobs (`check --ci-plan`): the suite runs in about half the
   * time of one job.
   */
  check: { testShards: 2 },
};
