import type { IncomingMessage, Sender } from './commands';

/**
 * Constrained command actions.
 *
 * A command can carry a short, fixed list of steps instead of one static reply.
 * The point is the behaviour a bot author actually asks for — answer, then edit
 * that same answer with the measured time — without ever running their code.
 *
 * What this deliberately is NOT:
 *  - no JavaScript evaluation, no `eval`, no `Function`, no templating language
 *    with expressions; the only substitution is a numeric latency token;
 *  - no shell, process, filesystem, network, database or token access: a step
 *    can only ask the platform to send or edit a message;
 *  - no loops, no conditionals, no variables beyond the two below.
 */

export type ActionStep =
  | { type: 'reply'; text: string }
  | { type: 'edit'; text: string };

export interface ActionResult {
  text: string;
  messageId: string | null;
}

const MAX_STEPS = 4;
const MAX_TEXT = 1500;

/** Tokens a step may contain. Anything else is left as literal text. */
function substitute(text: string, latencyMs: number): string {
  const latency = Math.max(0, Math.min(Math.round(latencyMs), 999999));
  return text.replace(/\{\{\s*latency\s*\}\}/gi, String(latency));
}

/**
 * Parse the stored JSON. Returns null when there is nothing usable, so the
 * caller keeps the plain static reply path.
 */
export function parseActions(raw: string | null | undefined): ActionStep[] | null {
  if (!raw) return null;
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > MAX_STEPS) return null;
  const steps: ActionStep[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') return null;
    const type = String((entry as any).type || '');
    const text = typeof (entry as any).text === 'string' ? (entry as any).text : '';
    if (type !== 'reply' && type !== 'edit') return null;
    if (!text || text.length > MAX_TEXT) return null;
    steps.push({ type, text } as ActionStep);
  }
  if (!steps.some((step) => step.type === 'reply')) return null;
  return steps;
}

/**
 * Run the steps in order. `edit` always targets the message this run just sent,
 * so an action can never touch someone else's message.
 */
export async function runActions(
  steps: ActionStep[],
  ctx: IncomingMessage,
  sender: Sender,
  startedAt: number
): Promise<ActionResult> {
  let messageId: string | null = null;
  let lastText = '';

  for (const step of steps) {
    const text = substitute(step.text, Date.now() - startedAt);
    if (step.type === 'reply') {
      const sent = await sender.sendText(ctx.chatId, text);
      messageId = sent && typeof sent === 'object' ? sent.messageId ?? null : null;
      lastText = text;
      continue;
    }
    if (!messageId) throw new Error('edit_without_reply');
    if (!sender.editText) throw new Error('platform_has_no_edit');
    await sender.editText(ctx.chatId, messageId, text);
    lastText = text;
  }

  return { text: lastText, messageId };
}
