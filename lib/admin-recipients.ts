/**
 * Shared admin-recipient resolution for ops alert emails (system-health digest
 * + capacity early-warning + anomaly alerts).
 *
 * Recipients, in priority order:
 *   1. If the DB setting `SiteSettings.opsAlertEmails` (comma-split) resolves to
 *      a NON-EMPTY list, it is the AUTHORITATIVE, EXCLUSIVE list — ops/error
 *      alerts go ONLY to those addresses. This is the admin-dashboard-managed
 *      control (task #183): an admin edits recipients from Settings and the SAME
 *      DB row is read by the Next app AND the Railway worker (the ops-alert
 *      sender), so one setting covers both without any env/redeploy.
 *   2. Else if `ADMIN_ALERT_EMAILS` (comma-split) is SET, it is the EXCLUSIVE
 *      list — legacy env override, kept as a fallback so nothing regresses for
 *      deployments that still rely on it.
 *   3. Otherwise (DB setting empty AND env unset), fall back to every
 *      `User.adminRole === "ADMIN"` email with `emailOnOpsAlerts === true` —
 *      so the feature still works with ZERO configuration, and individual
 *      admins can opt out from the Manage tab without touching env/DB settings.
 *
 * Addresses are normalised (trim + lowercase) and de-duplicated. The
 * per-recipient `messageKey` suffix on the sender side keeps EmailOutbox dedupe
 * correct across multiple recipients (see lib/email/admin-alerts.ts).
 *
 * This is the only place that resolves "who receives ops alerts".
 *
 * Recipient-safety contract: ops/system-health alerts may carry operational
 * detail and MUST only reach real admins / addresses an admin explicitly
 * configured. The resolution is therefore DB-setting → env → ADMIN users and
 * NOTHING ELSE — no `CONTACT_EMAIL` / general-inbox / repo-default fallback that
 * could bleed an internal alert to a public or non-admin address. When every
 * source is empty the caller must SKIP enqueueing (an empty list), and a config
 * warning is logged so the misconfiguration is visible. Sending to nobody is the
 * correct, safe behaviour here — better than leaking ops alerts to an unintended
 * recipient. (Writing the DB setting is admin-only — guarded by `requireAdmin`
 * in the PATCH /api/admin/settings route.)
 *
 * Failure contract: this runs inside a cron body. A DB read failure must NOT
 * blank the whole recipient list when a lower-priority source is configured — a
 * failed `SiteSettings` read degrades to the env list (admins only), and a
 * failed ADMIN-user read (with no env) degrades to the empty-skip path. So a
 * transient DB blip during the daily capacity check still pages a configured
 * env/on-call address when one exists.
 */
import { prisma } from "@/lib/prisma";
import { normaliseEmail } from "@/lib/email/outbox";

/**
 * Parse a comma-split recipient string into normalised, de-duplicated
 * addresses. Pure (no DB/env) so it is cheap and independently testable, and
 * shared by BOTH the env override and the DB setting so the two parse
 * identically. Empty / null input → `[]`.
 *
 * NOTE: there is intentionally no `CONTACT_EMAIL` (or other general-inbox)
 * fallback anywhere that consumes this — that could send ops alerts to a
 * non-admin address.
 */
export function parseRecipientList(raw: string | null | undefined): string[] {
  return dedupe(
    (raw ?? "")
      .split(",")
      .map((s) => normaliseEmail(s))
      .filter(Boolean),
  );
}

/**
 * Parse the optional comma-split `ADMIN_ALERT_EMAILS` env override. Returns
 * normalised, de-duplicated addresses.
 */
export function envAdminEmails(): string[] {
  return parseRecipientList(process.env.ADMIN_ALERT_EMAILS ?? "");
}

/**
 * Read the admin-managed DB setting `SiteSettings.opsAlertEmails` and parse it
 * into normalised, de-duplicated addresses. Never throws — a DB blip returns
 * `[]` (and logs), letting `adminRecipients()` fall through to the env/ADMIN
 * fallbacks instead of blanking the list. A direct `findUnique` (not the cached
 * `getSiteSettings`, which upserts) so this stays a pure, always-fresh read that
 * degrades gracefully.
 */
export async function dbSettingRecipients(): Promise<string[]> {
  try {
    const settings = await prisma.siteSettings.findUnique({
      where: { id: "default" },
      select: { opsAlertEmails: true },
    });
    return parseRecipientList(settings?.opsAlertEmails ?? "");
  } catch (err) {
    console.warn(
      "[admin-recipients] failed to read SiteSettings.opsAlertEmails — falling back to env/ADMIN:",
      err instanceof Error ? err.message : String(err),
    );
    return [];
  }
}

/**
 * Resolve the full ops-alert recipient list. Priority: DB setting
 * (`SiteSettings.opsAlertEmails`) → `ADMIN_ALERT_EMAILS` env → adminRole=ADMIN
 * users. Each higher-priority source is EXCLUSIVE when non-empty. Normalised +
 * de-duplicated. Never throws.
 *
 * When every source is EMPTY we return `[]` and log a config warning — we never
 * fall through to a general/default address, so an ops alert can never bleed to
 * a non-admin recipient. Callers treat `[]` as "skip enqueueing".
 */
export async function adminRecipients(): Promise<string[]> {
  // 1) DB setting is AUTHORITATIVE when populated — the admin-dashboard control.
  //    Read first so an admin can manage recipients without touching env, and so
  //    the app + worker (same DB row) agree on exactly one recipient list.
  const fromDbSetting = await dbSettingRecipients();
  if (fromDbSetting.length > 0) return fromDbSetting;

  // 2) EXCLUSIVE env override (legacy). When `ADMIN_ALERT_EMAILS` is set it is
  //    the AUTHORITATIVE list — we do NOT union it with every adminRole=ADMIN
  //    user. This lets the owner restrict ops/error alerts to a specific inbox
  //    even when OTHER admins exist. With no DB setting AND no env we fall back
  //    to the zero-config all-admins default below.
  const fromEnv = envAdminEmails();
  if (fromEnv.length > 0) return fromEnv;

  // 3) Zero-config default: every adminRole=ADMIN user who has not opted out.
  let fromDb: string[] = [];
  try {
    const admins = await prisma.user.findMany({
      where: {
        adminRole: "ADMIN",
        email: { not: "" },
        emailOnOpsAlerts: true,
      },
      select: { email: true },
    });
    fromDb = admins.map((u) => normaliseEmail(u.email ?? "")).filter(Boolean);
  } catch (err) {
    // DB blip — no DB setting and no env override resolved above, so there is no
    // safe fallback; the empty-list path below skips enqueueing.
    console.warn(
      "[admin-recipients] failed to query ADMIN users (no opsAlertEmails setting, no ADMIN_ALERT_EMAILS):",
      err instanceof Error ? err.message : String(err),
    );
  }

  const union = dedupe(fromDb);
  if (union.length > 0) return union;

  // Zero ADMIN users AND no DB setting AND no ADMIN_ALERT_EMAILS — there is no
  // safe recipient. Return an empty list (callers skip enqueueing) and surface
  // the misconfiguration rather than leaking an ops alert to a general address.
  console.warn(
    "[admin-recipients] no ADMIN users and no ADMIN_ALERT_EMAILS configured — " +
      "skipping ops alert (no safe recipient). Set the Ops-alert recipients in " +
      "Admin → Settings, set ADMIN_ALERT_EMAILS, or grant a user adminRole=ADMIN.",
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
