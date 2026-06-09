/**
 * Shared admin-recipient resolution for ops alert emails (system-health digest
 * + capacity early-warning).
 *
 * Recipients = the UNION of:
 *   1. Every `User.adminRole === "ADMIN"` email (queried from the DB) — so the
 *      feature works with ZERO configuration the moment an admin exists.
 *   2. An optional `ADMIN_ALERT_EMAILS` env (comma-split) — an override/escape
 *      hatch so ops can add an on-call address or a shared inbox that is not a
 *      registered admin user.
 *
 * Addresses are normalised (trim + lowercase) and de-duplicated so a person who
 * is both an ADMIN user and listed in the env only receives one copy. The
 * per-recipient `messageKey` suffix on the sender side keeps EmailOutbox dedupe
 * correct across multiple recipients (see lib/email/admin-alerts.ts).
 *
 * This is the only place that resolves "who receives ops alerts" — it promotes
 * the ad-hoc `ADMIN_EMAIL` convention at lib/portfolio/email.ts:24 to one shared
 * seam used by both Feature A and Feature B.
 *
 * Failure contract: this runs inside a cron body. A DB read failure must NOT
 * blank the whole recipient list when an env override is configured — we fall
 * back to the env list (and ultimately the repo default) so a transient DB blip
 * during the daily capacity check still pages a configured on-call address.
 */
import { prisma } from "@/lib/prisma";
import { normaliseEmail } from "@/lib/email/outbox";

/** Repo-wide default inbox, mirrors lib/portfolio/email.ts:24. */
const DEFAULT_ADMIN_EMAIL = "noreply@rippleugc.com";

/**
 * Parse the optional comma-split `ADMIN_ALERT_EMAILS` env override. Falls back
 * to `CONTACT_EMAIL` when unset. Returns normalised, de-duplicated addresses.
 * Pure (no DB) so it is cheap and independently testable.
 */
export function envAdminEmails(): string[] {
  const raw = process.env.ADMIN_ALERT_EMAILS ?? process.env.CONTACT_EMAIL ?? "";
  return dedupe(
    raw
      .split(",")
      .map((s) => normaliseEmail(s))
      .filter(Boolean),
  );
}

/**
 * Resolve the full ops-alert recipient list: ADMIN users (DB) ∪ env override,
 * normalised + de-duplicated. Never throws.
 *
 * Ordering: ADMIN users first (in DB order), then any env-only addresses, so
 * the output is stable for a given DB + env (helps test assertions and email
 * readability). When the DB read fails we degrade to the env list; when BOTH
 * are empty we fall back to the single repo default so an alert is never sent
 * to nobody.
 */
export async function adminRecipients(): Promise<string[]> {
  const fromEnv = envAdminEmails();

  let fromDb: string[] = [];
  try {
    const admins = await prisma.user.findMany({
      where: { adminRole: "ADMIN", email: { not: "" } },
      select: { email: true },
    });
    fromDb = admins
      .map((u) => normaliseEmail(u.email ?? ""))
      .filter(Boolean);
  } catch (err) {
    // DB blip — keep the env override working rather than blanking everyone.
    console.warn(
      "[admin-recipients] failed to query ADMIN users — using env override only:",
      err instanceof Error ? err.message : String(err),
    );
  }

  const union = dedupe([...fromDb, ...fromEnv]);
  if (union.length > 0) return union;

  // Zero admins AND no env override — fall back to the repo default so an
  // alert is never silently sent to an empty list.
  return [DEFAULT_ADMIN_EMAIL];
}

/** Stable, order-preserving de-duplication. */
function dedupe(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}
