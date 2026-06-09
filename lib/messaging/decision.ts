/**
 * Parse a platform button custom_id / action_id into a (decision, postId) pair.
 *
 * Discord buttons use   `approve:{postId}`      / `reject:{postId}`.
 * Slack  buttons use     `approve_post:{postId}` / `reject_post:{postId}`.
 *
 * Centralizing the parse keeps the two webhook routes thin and lets the rules be
 * unit-tested without spinning up a route. Returns null for anything that isn't
 * one of our approval buttons (so a stray component interaction is ignored, not
 * mis-decided).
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
