/**
 * Cross-user-visible creator display name resolution (owner decision:
 * "mask it", 2026-07). Used anywhere a leaderboard/roster row is shown to
 * OTHER members (not just the row's own creator or brand leadership) and the
 * creator has no `name` set.
 *
 * The raw email must NEVER be emitted in a cross-user-visible payload — only
 * `name` (safe) or a masked local-part (this helper) is safe to serialize.
 * Contrast with `lib/referral/mask.ts::maskEmail`, which keeps the domain
 * visible for a lower-exposure, leader-only surface — this helper drops the
 * domain entirely because leaderboard rows are visible to every peer member.
 */

/**
 * Mask an email's local part to the first 2-3 characters + an ellipsis,
 * NEVER including the "@domain" part. Used only as a last-resort fallback
 * when a creator has no display name.
 */
export function maskEmailLocalPart(email: string): string {
  const local = email.split("@")[0] ?? "";
  if (!local) return "Creator";
  const visible = local.slice(0, Math.min(3, local.length));
  return `${visible}…`;
}

/**
 * Resolve the display name for a cross-user-visible leaderboard/roster row:
 * the creator's own `name` when set, otherwise a masked email fallback that
 * never reveals the raw address (or its domain) to other members.
 */
export function resolveCreatorDisplayName(
  name: string | null | undefined,
  email: string,
): string {
  return name ?? maskEmailLocalPart(email);
}
