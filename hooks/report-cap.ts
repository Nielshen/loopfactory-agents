/**
 * The report cap (docs/plan/planning.md, section 8) as a plugin hook: when
 * one of the plugin's agents ends with a final message over its cap (a
 * worker 200 words, the reviewer 400), the hook blocks the stop once and
 * asks for a shorter report that names the detail file. It fires on
 * `SubagentStop` of these agents only (the matcher in `hooks.json`), so a
 * main-session turn and other agents cost nothing. Pure apart from stdin and
 * stdout; it calls no model. It fails open: input it cannot read lets the
 * agent stop (exit 0, no output), because a cap must never trap an agent.
 *
 * Cost: one Bun start (about 7 ms) when one of these agents stops, no tokens
 * unless it blocks; a block costs one more turn of the agent that wrote the
 * long report.
 */

const PLUGIN_PREFIX = 'loopfactory:';
/** Word caps per agent, by name without the plugin prefix. */
const CAPS: Readonly<Record<string, number>> = {
  implementer: 200,
  'test-implementer': 200,
  reviewer: 400,
};

/** The hook's answer to one stop event, `undefined` to let it stop. */
export function decide(input: unknown): Block | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const event = input as Record<string, unknown>;
  if (event.hook_event_name !== 'SubagentStop') return undefined;
  if (event.stop_hook_active === true) return undefined;
  const type = typeof event.agent_type === 'string' ? event.agent_type : '';
  if (!type.startsWith(PLUGIN_PREFIX)) return undefined;
  const cap = CAPS[type.slice(PLUGIN_PREFIX.length)];
  if (cap === undefined) return undefined;
  const message =
    typeof event.last_assistant_message === 'string'
      ? event.last_assistant_message
      : '';
  const words = message.split(/\s+/).filter((word) => word !== '').length;
  if (words <= cap) return undefined;
  return {
    decision: 'block',
    reason: `Your report has ${words} words; the cap is ${cap}. Move the details into your detail file and send the report again, at most ${cap} words, naming that file.`,
  };
}

interface Block {
  readonly decision: 'block';
  readonly reason: string;
}

if (import.meta.main) {
  const answer = decide(readEvent(await Bun.stdin.text()));
  if (answer !== undefined) console.log(JSON.stringify(answer));
}

/** The hook event on stdin, `undefined` when it is empty or not JSON (fail open). */
function readEvent(text: string): unknown {
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
