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
 *
 * Hardening (codex HIGH, narrowly scoped): a user-set `name` is treated as
 * ABSENT (and masked) when it would itself leak the email into the peer-visible
 * payload — i.e. when, trimmed + case-insensitive, it equals the email, or
 * CONTAINS the full email, or CONTAINS the email's domain part. Also, an empty
 * or whitespace-only name (which `??` alone missed, producing a blank
 * leaderboard row) falls through to the mask. Ordinary names — including one
 * that merely contains an unrelated "@handle" whose domain is not the creator's
 * — pass through unchanged.
 */
export function resolveCreatorDisplayName(
  name: string | null | undefined,
  email: string,
): string {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return maskEmailLocalPart(email);

  const lowerName = trimmed.toLowerCase();
  const lowerEmail = email.trim().toLowerCase();
  const domain = lowerEmail.split("@")[1] ?? "";

  const leaksEmail =
    (lowerEmail.length > 0 && lowerName.includes(lowerEmail)) ||
    (domain.length > 0 && lowerName.includes(domain));

  if (leaksEmail) return maskEmailLocalPart(email);

  return name as string;
}
