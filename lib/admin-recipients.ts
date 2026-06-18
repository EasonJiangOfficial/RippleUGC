/**
 * Shared admin-recipient resolution for ops alert emails (system-health digest
 * + capacity early-warning).
 *
 * Recipients:
 *   1. If `ADMIN_ALERT_EMAILS` (comma-split) is SET, it is the EXCLUSIVE list —
 *      ops/error alerts go ONLY to those addresses, even when other
 *      adminRole=ADMIN users exist. This is how the owner restricts alerts to a
 *      specific inbox (e.g. just their own) without every admin getting paged.
 *   2. Otherwise (env unset), fall back to every `User.adminRole === "ADMIN"`
 *      email — so the feature still works with ZERO configuration.
 *
 * Addresses are normalised (trim + lowercase) and de-duplicated. The
 * per-recipient `messageKey` suffix on the sender side keeps EmailOutbox dedupe
 * correct across multiple recipients (see lib/email/admin-alerts.ts).
 *
 * This is the only place that resolves "who receives ops alerts".
 *
 * Recipient-safety contract: ops/system-health alerts may carry operational
 * detail and MUST only reach real admins. The union is therefore ADMIN users ∪
 * `ADMIN_ALERT_EMAILS` and NOTHING ELSE — no `CONTACT_EMAIL` / general-inbox /
 * repo-default fallback that could bleed an internal alert to a public or
 * non-admin address. When the union is empty the caller must SKIP enqueueing
 * (an empty list), and a config warning is logged so the misconfiguration is
 * visible. Sending to nobody is the correct, safe behaviour here — better than
 * leaking ops alerts to an unintended recipient.
 *
 * Failure contract: this runs inside a cron body. A DB read failure must NOT
 * blank the whole recipient list when an env override is configured — we fall
 * back to the env list (admins only) so a transient DB blip during the daily
 * capacity check still pages a configured on-call admin address.
 */
import { prisma } from "@/lib/prisma";
import { normaliseEmail } from "@/lib/email/outbox";

/**
 * Parse the optional comma-split `ADMIN_ALERT_EMAILS` env override. Returns
 * normalised, de-duplicated addresses. Pure (no DB) so it is cheap and
 * independently testable.
 *
 * NOTE: this is ADMIN_ALERT_EMAILS ONLY — there is intentionally no
 * `CONTACT_EMAIL` (or other general-inbox) fallback, which could send ops
 * alerts to a non-admin address.
 */
export function envAdminEmails(): string[] {
  const raw = process.env.ADMIN_ALERT_EMAILS ?? "";
  return dedupe(
    raw
      .split(",")
      .map((s) => normaliseEmail(s))
      .filter(Boolean),
  );
}

/**
 * Resolve the full ops-alert recipient list: ADMIN users (DB) ∪
 * `ADMIN_ALERT_EMAILS`, normalised + de-duplicated. Never throws.
 *
 * Ordering: ADMIN users first (in DB order), then any env-only addresses, so
 * the output is stable for a given DB + env (helps test assertions and email
 * readability). When the DB read fails we degrade to the env list (admins
 * only). When the union is EMPTY we return `[]` and log a config warning — we
 * never fall through to a general/default address, so an ops alert can never
 * bleed to a non-admin recipient. Callers treat `[]` as "skip enqueueing".
 */
export async function adminRecipients(): Promise<string[]> {
  const fromEnv = envAdminEmails();

  // EXCLUSIVE override: when `ADMIN_ALERT_EMAILS` is set, it is the AUTHORITATIVE
  // recipient list — we do NOT union it with every adminRole=ADMIN user. This
  // lets the owner restrict ops/error alerts to a specific inbox (e.g. only
  // their own address) even when OTHER admins exist (a second admin should not
  // automatically receive ops alerts). With no env set we fall back to the
  // zero-config all-admins default below.
  if (fromEnv.length > 0) return fromEnv;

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
    // DB blip — no env override is set here (we returned above if it were), so
    // there is no safe fallback; the empty-list path below skips enqueueing.
    console.warn(
      "[admin-recipients] failed to query ADMIN users (no ADMIN_ALERT_EMAILS set):",
      err instanceof Error ? err.message : String(err),
    );
  }

  const union = dedupe(fromDb);
  if (union.length > 0) return union;

  // Zero ADMIN users AND no ADMIN_ALERT_EMAILS — there is no safe recipient.
  // Return an empty list (callers skip enqueueing) and surface the
  // misconfiguration rather than leaking an ops alert to a general address.
  console.warn(
    "[admin-recipients] no ADMIN users and no ADMIN_ALERT_EMAILS configured — " +
      "skipping ops alert (no safe recipient). Set ADMIN_ALERT_EMAILS or grant a user adminRole=ADMIN.",
  );
  return [];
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
