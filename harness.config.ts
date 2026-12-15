/**
 * The harness's own `harness.config.ts` (docs/plan/layout.md, section 3).
 * Every key it leaves out takes the default of `src/harness-config.ts`.
 */
export default {
  /**
   * Characters a session costs before the first prompt: the plugin's listing
   * lines plus the fixture app's `AGENTS.md` (`loopfactory context`), which
   * stands for a lean product: only the lines no tool enforces. Set just
   * above the total recorded in `evals/context.jsonl`; raising it is a
   * reviewed one-line diff.
   */
  contextBudget: 4500,
};
