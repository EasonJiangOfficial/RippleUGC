/**
 * Attribution-key helpers for the per-user cost dashboard (lib/usage/meter.ts).
 *
 * Every UsageMonthly row is keyed by an `attributionKey`:
 *   - "user:<User.id>"   — a real creator's own action incurred the cost.
 *   - "system:<reason>"  — shared/background work with no single attributable
 *     user (batch enrichment, admin-triggered crawls, cron jobs). `<reason>`
 *     is a short kebab-case tag identifying the job, e.g.
 *     "system:inspiration-embeddings".
 *
 * Callers MUST use one of these two constructors rather than hand-building
 * the string — this is the one place the "user:" / "system:" prefix contract
 * lives, so it can never drift between metering call sites.
 */

const USER_PREFIX = "user:";
const SYSTEM_PREFIX = "system:";

/** Build the attribution key for a real user's own usage. */
export function userAttributionKey(userId: string): string {
  if (!userId) {
    throw new Error("userAttributionKey: userId must be non-empty");
  }
  return `${USER_PREFIX}${userId}`;
}

/**
 * Build the attribution key for shared/background usage that has no single
 * attributable user. `reason` should be a short, stable, kebab-case tag (it
 * becomes part of the unique key, so keep it consistent across calls for the
 * same job).
 */
export function systemAttributionKey(reason: string): string {
  if (!reason) {
    throw new Error("systemAttributionKey: reason must be non-empty");
  }
  return `${SYSTEM_PREFIX}${reason}`;
}

/** True when `attributionKey` is a "user:*" key. */
export function isUserAttribution(attributionKey: string): boolean {
  return attributionKey.startsWith(USER_PREFIX);
}

/** True when `attributionKey` is a "system:*" key. */
export function isSystemAttribution(attributionKey: string): boolean {
  return attributionKey.startsWith(SYSTEM_PREFIX);
}

/**
 * Extract the User.id from a "user:<id>" attribution key, or `null` for a
 * "system:*" key (or anything else that doesn't match the contract).
 */
export function userIdFromAttribution(attributionKey: string): string | null {
  if (!isUserAttribution(attributionKey)) return null;
  const id = attributionKey.slice(USER_PREFIX.length);
  return id.length > 0 ? id : null;
}
