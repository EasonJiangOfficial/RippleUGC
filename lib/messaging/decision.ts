/**
 * Parse a platform button custom_id / action_id into a (decision, postId) pair,
 * plus the reject-reason modal helpers shared by both webhook routes.
 *
 * Discord buttons use   `approve:{postId}`      / `reject:{postId}`.
 * Slack  buttons use     `approve_post:{postId}` / `reject_post:{postId}`.
 * Discord reject modal:  `reject_modal:{postId}` (MODAL_SUBMIT, type 5).
 * Slack  reject modal:   callback_id `reject_post_modal` + private_metadata
 *                        JSON `{ postId, channelId }` (view_submission).
 *
 * Centralizing the parse keeps the two webhook routes thin and lets the rules be
 * unit-tested without spinning up a route. Returns null for anything that isn't
 * one of our approval buttons/modals (so a stray interaction is ignored, not
 * mis-decided). Everything here treats its input as UNTRUSTED — Discord/Slack
 * payloads are external input at a system boundary and are validated shape-by-
 * shape before use.
 */

export interface ParsedDecision {
  decision: "APPROVED" | "REJECTED";
  postId: string;
}

/** Discord: `approve:{id}` / `reject:{id}`. */
export function parseDiscordCustomId(customId: unknown): ParsedDecision | null {
  if (typeof customId !== "string") return null;
  const sep = customId.indexOf(":");
  if (sep === -1) return null;
  const action = customId.slice(0, sep);
  const postId = customId.slice(sep + 1);
  if (!postId) return null;
  if (action === "approve") return { decision: "APPROVED", postId };
  if (action === "reject") return { decision: "REJECTED", postId };
  return null;
}

/** Slack: `approve_post:{id}` / `reject_post:{id}`. */
export function parseSlackActionId(actionId: unknown): ParsedDecision | null {
  if (typeof actionId !== "string") return null;
  const sep = actionId.indexOf(":");
  if (sep === -1) return null;
  const action = actionId.slice(0, sep);
  const postId = actionId.slice(sep + 1);
  if (!postId) return null;
  if (action === "approve_post") return { decision: "APPROVED", postId };
  if (action === "reject_post") return { decision: "REJECTED", postId };
  return null;
}

// ─── Reject-reason modal helpers ─────────────────────────────────────────────

/** Max stored reject-reason length (chars) — every surface clamps to this. */
export const MAX_REJECT_REASON_LENGTH = 1000;

/** Discord reject-modal custom_id prefix (`reject_modal:{postId}`). */
const DISCORD_REJECT_MODAL_PREFIX = "reject_modal:";

/** Discord MODAL_SUBMIT: `reject_modal:{id}` → postId, else null. */
export function parseDiscordRejectModalId(customId: unknown): string | null {
  if (typeof customId !== "string") return null;
  if (!customId.startsWith(DISCORD_REJECT_MODAL_PREFIX)) return null;
  const postId = customId.slice(DISCORD_REJECT_MODAL_PREFIX.length);
  return postId.length > 0 ? postId : null;
}

/** Build the Discord reject-modal custom_id for a post. */
export function buildDiscordRejectModalId(postId: string): string {
  return `${DISCORD_REJECT_MODAL_PREFIX}${postId}`;
}

/**
 * Normalize a raw modal text value into a stored reason: trim, empty → null,
 * clamp to MAX_REJECT_REASON_LENGTH so a crafted payload can't bloat the row.
 */
export function normalizeRejectReason(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_REJECT_REASON_LENGTH);
}

/**
 * Extract a text-input value from a Discord MODAL_SUBMIT `data.components`
 * tree by the input's custom_id. Handles BOTH layouts Discord may send:
 *   - Label component (type 18, current): `{ component: { custom_id, value } }`
 *   - Action Row (type 1, legacy):        `{ components: [{ custom_id, value }] }`
 * Defensive against arbitrary shapes — never throws on untrusted input.
 */
export function extractDiscordModalValue(
  components: unknown,
  customId: string,
): string | null {
  if (!Array.isArray(components)) return null;
  for (const row of components) {
    if (!row || typeof row !== "object") continue;
    const r = row as {
      custom_id?: unknown;
      value?: unknown;
      component?: unknown;
      components?: unknown;
    };
    // A bare text input at this level (defensive).
    if (r.custom_id === customId && typeof r.value === "string") return r.value;
    // Label component (type 18) — single nested `component`.
    if (r.component && typeof r.component === "object") {
      const c = r.component as { custom_id?: unknown; value?: unknown };
      if (c.custom_id === customId && typeof c.value === "string") return c.value;
    }
    // Action Row (type 1) — nested `components` array.
    if (Array.isArray(r.components)) {
      const nested = extractDiscordModalValue(r.components, customId);
      if (nested !== null) return nested;
    }
  }
  return null;
}

/** Slack reject-modal identifiers (views.open ↔ view_submission contract). */
export const SLACK_REJECT_MODAL_CALLBACK_ID = "reject_post_modal";
export const SLACK_REJECT_REASON_BLOCK_ID = "reject_reason_block";
export const SLACK_REJECT_REASON_ACTION_ID = "reason";

/**
 * The state we round-trip through the Slack modal's `private_metadata`.
 * `channelId` is the CHANNEL-BINDING key: the channel the reject button was
 * clicked in, captured at views.open time, because the view_submission payload
 * itself carries no channel. Slack signs the whole payload, so this cannot be
 * forged without the signing secret.
 */
export interface SlackRejectModalMeta {
  readonly postId: string;
  readonly channelId?: string;
}

/** Serialize the modal metadata (≤3000 chars per Slack's private_metadata cap). */
export function buildSlackRejectModalMetadata(meta: SlackRejectModalMeta): string {
  return JSON.stringify({
    postId: meta.postId,
    ...(meta.channelId ? { channelId: meta.channelId } : {}),
  });
}

/** Parse + validate the round-tripped private_metadata. Null on any bad shape. */
export function parseSlackRejectModalMetadata(
  raw: unknown,
): SlackRejectModalMeta | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    const parsed = JSON.parse(raw) as { postId?: unknown; channelId?: unknown };
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.postId !== "string" || parsed.postId.length === 0) {
      return null;
    }
    const channelId =
      typeof parsed.channelId === "string" && parsed.channelId.length > 0
        ? parsed.channelId
        : undefined;
    return { postId: parsed.postId, channelId };
  } catch {
    return null;
  }
}

/**
 * Extract a submitted input value from a Slack view_submission `view.state`
 * by action_id (`state.values[blockId][actionId].value`). Iterates the block
 * map so a block_id rename can't silently drop the reason. Never throws on
 * untrusted input.
 */
export function extractSlackViewValue(
  state: unknown,
  actionId: string,
): string | null {
  if (!state || typeof state !== "object") return null;
  const values = (state as { values?: unknown }).values;
  if (!values || typeof values !== "object") return null;
  for (const block of Object.values(values as Record<string, unknown>)) {
    if (!block || typeof block !== "object") continue;
    const entry = (block as Record<string, unknown>)[actionId];
    if (!entry || typeof entry !== "object") continue;
    const value = (entry as { value?: unknown }).value;
    if (typeof value === "string") return value;
  }
  return null;
}
