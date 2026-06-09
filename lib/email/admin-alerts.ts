/**
 * Admin ops-alert email helpers — system-health digest, CRITICAL-immediate, and
 * capacity early-warning. Server/worker-only; plain HTML strings styled to match
 * lib/portfolio/email.ts.
 *
 * Every send goes ONLY through `enqueueEmail` → EmailOutbox → the worker drain →
 * the Resend/SES provider chain. No direct provider call (one-email-path
 * principle). From-address is the provider's job.
 *
 * Dedupe: `enqueueEmail` is idempotent on `messageKey`, so a stable, per-window,
 * per-recipient key makes a given digest/warning send EXACTLY once even if two
 * replicas race or the cron is retried. The per-recipient suffix is what keeps
 * dedupe correct across multiple admins (one shared key would send to only the
 * first recipient).
 */
import { enqueueEmail } from "@/lib/email/outbox";
import { adminRecipients } from "@/lib/admin-recipients";
import type { CapacityFinding, FindingsSummary } from "@/lib/capacity/evaluate";

const ACCENT = "#2563eb";
const CRIT_COLOR = "#dc2626";
const WARN_COLOR = "#d97706";
const UNKNOWN_COLOR = "#6b7280";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://rippleugc.com";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Shared card shell so every ops email looks consistent. */
function shell(inner: string): string {
  return `
    <div style="font-family:Inter,Arial,sans-serif;max-width:640px;margin:0 auto;padding:32px 24px;background:#ffffff;color:#09090b;border-radius:16px;border:1px solid #e4e4e7;">
      ${inner}
      <p style="color:#a1a1aa;font-size:12px;margin-top:28px;text-align:center;">RippleUGC · Ops Alerts</p>
    </div>`;
}

// ─── Shared alert shape (decoupled from Prisma so it's trivially testable) ───

export interface HealthAlertRow {
  id: string;
  severity: string; // INFO | WARN | ERROR | CRITICAL
  source: string;
  code: string;
  message: string;
  occurrenceCount: number;
  lastSeenAt: Date;
  reopenCount?: number;
}

const SEVERITY_RANK: Record<string, number> = {
  INFO: 0,
  WARN: 1,
  ERROR: 2,
  CRITICAL: 3,
};

function worstSeverity(alerts: ReadonlyArray<HealthAlertRow>): string {
  let worst = "INFO";
  for (const a of alerts) {
    if ((SEVERITY_RANK[a.severity] ?? 0) > (SEVERITY_RANK[worst] ?? 0)) {
      worst = a.severity;
    }
  }
  return worst;
}

function severityColor(sev: string): string {
  if (sev === "CRITICAL") return CRIT_COLOR;
  if (sev === "ERROR") return WARN_COLOR;
  return UNKNOWN_COLOR;
}

function alertRowHtml(a: HealthAlertRow): string {
  const color = severityColor(a.severity);
  const seen = a.lastSeenAt.toISOString().replace("T", " ").slice(0, 19);
  return `
    <tr style="border-top:1px solid #f4f4f5;">
      <td style="padding:8px 8px;vertical-align:top;"><span style="display:inline-block;padding:2px 8px;border-radius:6px;background:${color};color:#fff;font-size:11px;font-weight:600;">${escapeHtml(a.severity)}</span></td>
      <td style="padding:8px 8px;vertical-align:top;font-size:13px;color:#3f3f46;">
        <strong>${escapeHtml(a.source)}</strong> · ${escapeHtml(a.code)}<br/>
        <span style="color:#71717a;">${escapeHtml(a.message.slice(0, 240))}</span>
      </td>
      <td style="padding:8px 8px;vertical-align:top;font-size:12px;color:#71717a;white-space:nowrap;">×${a.occurrenceCount}<br/>${escapeHtml(seen)} UTC</td>
    </tr>`;
}

// ─── Feature A: system-health digest ────────────────────────────────────────

/**
 * Build the digest HTML + subject. Pure — exported so tests assert structure
 * without the DB/outbox.
 *
 * `totalCount` is the TRUE number of eligible ERROR alerts in the incident; it
 * may exceed `alerts.length` when the displayed list was capped (e.g. a >50-code
 * incident shows the top 50 + a "and N more" line). Defaults to the displayed
 * length when omitted. The subject + header always count the true total so a
 * large incident is never under-reported.
 */
export function buildDigestEmail(
  alerts: ReadonlyArray<HealthAlertRow>,
  totalCount: number = alerts.length,
): { subject: string; html: string } {
  const worst = worstSeverity(alerts);
  const total = Math.max(totalCount, alerts.length);
  const overflow = total - alerts.length;
  const subject = `[RippleUGC] ${total} new system-health alert(s) — ${worst}`;
  const rows = alerts.map(alertRowHtml).join("");
  const moreLine =
    overflow > 0
      ? `<p style="color:#71717a;font-size:12px;margin:10px 0 0;text-align:center;">…and ${overflow} more — showing the ${alerts.length} most recent. <a href="${escapeHtml(APP_URL)}/admin" style="color:${ACCENT};">Open System Health</a> for the full list.</p>`
      : "";
  const html = shell(`
    <h1 style="font-size:20px;margin:0 0 8px;">New system-health alerts</h1>
    <p style="color:#52525b;margin:0 0 16px;line-height:1.6;font-size:14px;">
      ${total} alert(s) fired or re-opened in the last window (worst: <strong style="color:${severityColor(worst)};">${escapeHtml(worst)}</strong>).
    </p>
    <table style="width:100%;border-collapse:collapse;">
      <thead><tr><th style="text-align:left;padding:6px 8px;font-size:11px;color:#a1a1aa;text-transform:uppercase;">Sev</th><th style="text-align:left;padding:6px 8px;font-size:11px;color:#a1a1aa;text-transform:uppercase;">Source · Code · Message</th><th style="text-align:left;padding:6px 8px;font-size:11px;color:#a1a1aa;text-transform:uppercase;">Count · Last seen</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${moreLine}
    <div style="text-align:center;margin:28px 0 8px;">
      <a href="${escapeHtml(APP_URL)}/admin" style="display:inline-block;background:${ACCENT};color:#fff;padding:12px 24px;border-radius:10px;text-decoration:none;font-weight:600;font-size:14px;">Open System Health</a>
    </div>
  `);
  return { subject, html };
}

/**
 * Enqueue ONE digest email per admin recipient, deduped on
 * `health-digest:<windowKey>:<recipient>`. No-op when there are no alerts.
 *
 * Returns the per-recipient enqueue results (useful for tests + heartbeat
 * messages). `windowKey` is the 10-minute bucket so the same window sends once.
 * `totalCount` is the TRUE eligible-ERROR count (≥ `alerts.length`); the email
 * shows the (possibly capped) `alerts` slice but counts the true total so a
 * large incident is never under-reported.
 */
export async function sendHealthAlertDigest(
  alerts: ReadonlyArray<HealthAlertRow>,
  windowKey: string,
  totalCount: number = alerts.length,
): Promise<Array<{ to: string; deduped: boolean }>> {
  if (alerts.length === 0) return [];
  const { subject, html } = buildDigestEmail(alerts, totalCount);
  const recipients = await adminRecipients();
  const out: Array<{ to: string; deduped: boolean }> = [];
  for (const to of recipients) {
    const res = await enqueueEmail({
      messageKey: `health-digest:${windowKey}:${to}`,
      to,
      subject,
      html,
    });
    out.push({ to, deduped: res.deduped });
  }
  return out;
}

// ─── Feature A: CRITICAL immediate path ─────────────────────────────────────

/** Build the single-alert CRITICAL email. Pure — exported for tests. */
export function buildCriticalEmail(
  alert: HealthAlertRow,
): { subject: string; html: string } {
  const subject = `[RippleUGC] CRITICAL — ${alert.source}:${alert.code}`;
  const html = shell(`
    <h1 style="font-size:20px;margin:0 0 8px;color:${CRIT_COLOR};">CRITICAL system-health alert</h1>
    <table style="width:100%;border-collapse:collapse;font-size:14px;color:#3f3f46;">
      <tr><td style="padding:6px 0;color:#a1a1aa;width:110px;">Source</td><td><strong>${escapeHtml(alert.source)}</strong></td></tr>
      <tr><td style="padding:6px 0;color:#a1a1aa;">Code</td><td>${escapeHtml(alert.code)}</td></tr>
      <tr><td style="padding:6px 0;color:#a1a1aa;">Occurrences</td><td>×${alert.occurrenceCount}</td></tr>
      <tr><td style="padding:6px 0;color:#a1a1aa;">Last seen</td><td>${escapeHtml(alert.lastSeenAt.toISOString())}</td></tr>
    </table>
    <pre style="margin-top:14px;padding:14px;background:#fef2f2;border:1px solid #fecaca;border-radius:10px;font-size:12px;white-space:pre-wrap;overflow-x:auto;color:#7f1d1d;">${escapeHtml(alert.message.slice(0, 4000))}</pre>
    <div style="text-align:center;margin:24px 0 4px;">
      <a href="${escapeHtml(APP_URL)}/admin" style="display:inline-block;background:${CRIT_COLOR};color:#fff;padding:12px 24px;border-radius:10px;text-decoration:none;font-weight:600;font-size:14px;">Open System Health</a>
    </div>
  `);
  return { subject, html };
}

/**
 * Enqueue an IMMEDIATE email for a single CRITICAL alert, one per recipient,
 * deduped on `health-critical:<alertId>:<reopenCount>:<recipient>`. The
 * reopenCount in the key lets a resolve-then-reopen of the SAME alert re-page
 * (a fresh incident) while a repeat of the same open incident stays silent.
 */
export async function sendCriticalAlert(
  alert: HealthAlertRow,
): Promise<Array<{ to: string; deduped: boolean }>> {
  const { subject, html } = buildCriticalEmail(alert);
  const recipients = await adminRecipients();
  const reopen = alert.reopenCount ?? 0;
  const out: Array<{ to: string; deduped: boolean }> = [];
  for (const to of recipients) {
    const res = await enqueueEmail({
      messageKey: `health-critical:${alert.id}:${reopen}:${to}`,
      to,
      subject,
      html,
    });
    out.push({ to, deduped: res.deduped });
  }
  return out;
}

// ─── Feature B: capacity early-warning ──────────────────────────────────────

function fmtUnit(value: number, unit: CapacityFinding["unit"]): string {
  if (unit === "bytes") return fmtBytes(value);
  if (unit === "minutes") return `${Math.round(value).toLocaleString()} min`;
  if (unit === "tokens") return `${Math.round(value).toLocaleString()} tok`;
  if (unit === "emails") return `${Math.round(value).toLocaleString()} emails`;
  return Math.round(value).toLocaleString();
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

function findingColor(level: CapacityFinding["level"]): string {
  if (level === "crit") return CRIT_COLOR;
  if (level === "warn") return WARN_COLOR;
  return UNKNOWN_COLOR;
}

function findingRowHtml(f: CapacityFinding): string {
  const color = findingColor(f.level);
  const pctLabel = f.pct === null ? "—" : `${(f.pct * 100).toFixed(1)}%`;
  const usedLabel = f.used === null ? "unknown" : fmtUnit(f.used, f.unit);
  const limitLabel = fmtUnit(f.limit, f.unit);
  const runwayLabel = f.runwayDays === null ? "—" : `~${f.runwayDays}d`;
  const flags = [f.estimated ? "est." : null, f.over ? "OVER" : null]
    .filter(Boolean)
    .join(" · ");
  return `
    <tr style="border-top:1px solid #f4f4f5;">
      <td style="padding:8px 8px;"><span style="display:inline-block;padding:2px 8px;border-radius:6px;background:${color};color:#fff;font-size:11px;font-weight:600;">${escapeHtml(f.level.toUpperCase())}</span></td>
      <td style="padding:8px 8px;font-size:13px;color:#3f3f46;"><strong>${escapeHtml(f.label)}</strong>${flags ? ` <span style="color:#a1a1aa;font-size:11px;">(${escapeHtml(flags)})</span>` : ""}</td>
      <td style="padding:8px 8px;font-size:13px;color:#52525b;white-space:nowrap;">${escapeHtml(usedLabel)} / ${escapeHtml(limitLabel)}</td>
      <td style="padding:8px 8px;font-size:13px;font-weight:600;color:${color};">${escapeHtml(pctLabel)}</td>
      <td style="padding:8px 8px;font-size:12px;color:#71717a;white-space:nowrap;">${escapeHtml(runwayLabel)}</td>
    </tr>`;
}

/**
 * Build the capacity-warning HTML + subject from the actionable findings.
 * Findings are sorted crit → warn → unknown. Pure — exported for tests.
 */
export function buildCapacityEmail(
  findings: ReadonlyArray<CapacityFinding>,
  summary: FindingsSummary,
): { subject: string; html: string } {
  const order: Record<string, number> = { crit: 0, warn: 1, unknown: 2 };
  const actionable = findings
    .filter(
      (f) => f.level === "crit" || f.level === "warn" || f.level === "unknown",
    )
    .sort((a, b) => (order[a.level] ?? 9) - (order[b.level] ?? 9));

  const subject = `[RippleUGC] Capacity warning — ${summary.crit} critical / ${summary.warn} near limit`;

  const rows = actionable.map(findingRowHtml).join("");
  const estimated = actionable.filter((f) => f.estimated).map((f) => f.label);
  const unknown = actionable
    .filter((f) => f.level === "unknown")
    .map((f) => f.label);

  const footerParts: string[] = [];
  if (estimated.length > 0) {
    footerParts.push(
      `<strong>Estimated</strong> (no first-party usage API): ${escapeHtml(estimated.join(", "))}.`,
    );
  }
  if (unknown.length > 0) {
    footerParts.push(
      `<strong>Could not be read this run</strong> (visibility gap, NOT all-clear): ${escapeHtml(unknown.join(", "))}.`,
    );
  }
  footerParts.push(
    `${summary.ok} provider(s) OK, ${summary.unconfigured} with no limit configured.`,
  );

  const html = shell(`
    <h1 style="font-size:20px;margin:0 0 8px;">Capacity early-warning</h1>
    <p style="color:#52525b;margin:0 0 16px;line-height:1.6;font-size:14px;">
      ${summary.crit} provider(s) at/above the critical threshold, ${summary.warn} approaching the limit, ${summary.unknown} unreadable this run.
    </p>
    <table style="width:100%;border-collapse:collapse;">
      <thead><tr>
        <th style="text-align:left;padding:6px 8px;font-size:11px;color:#a1a1aa;text-transform:uppercase;">Level</th>
        <th style="text-align:left;padding:6px 8px;font-size:11px;color:#a1a1aa;text-transform:uppercase;">Provider</th>
        <th style="text-align:left;padding:6px 8px;font-size:11px;color:#a1a1aa;text-transform:uppercase;">Used / Limit</th>
        <th style="text-align:left;padding:6px 8px;font-size:11px;color:#a1a1aa;text-transform:uppercase;">%</th>
        <th style="text-align:left;padding:6px 8px;font-size:11px;color:#a1a1aa;text-transform:uppercase;">Runway</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p style="color:#a1a1aa;font-size:12px;margin-top:18px;line-height:1.6;">${footerParts.join(" ")}</p>
    <div style="text-align:center;margin:20px 0 4px;">
      <a href="${escapeHtml(APP_URL)}/admin" style="display:inline-block;background:${ACCENT};color:#fff;padding:12px 24px;border-radius:10px;text-decoration:none;font-weight:600;font-size:14px;">Open Admin</a>
    </div>
  `);
  return { subject, html };
}

/**
 * Enqueue ONE capacity-warning email per recipient, deduped on
 * `capacity:<dayKey>:<recipient>` → at most one capacity email per UTC day even
 * if the daily cron is retried. No-op when there are no actionable findings.
 */
export async function sendCapacityWarning(
  findings: ReadonlyArray<CapacityFinding>,
  summary: FindingsSummary,
  dayKey: string,
): Promise<Array<{ to: string; deduped: boolean }>> {
  const actionable = findings.some(
    (f) => f.level === "crit" || f.level === "warn" || f.level === "unknown",
  );
  if (!actionable) return [];

  const { subject, html } = buildCapacityEmail(findings, summary);
  const recipients = await adminRecipients();
  const out: Array<{ to: string; deduped: boolean }> = [];
  for (const to of recipients) {
    const res = await enqueueEmail({
      messageKey: `capacity:${dayKey}:${to}`,
      to,
      subject,
      html,
    });
    out.push({ to, deduped: res.deduped });
  }
  return out;
}
