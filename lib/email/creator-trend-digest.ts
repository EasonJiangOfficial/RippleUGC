/**
 * Daily creator-trend digest email — sent to the org account email (the
 * brand manager / community leader) by the 05:30 UTC trend cron when NEW
 * alerts fired for their creators in that run. One email per org per UTC day
 * (outbox messageKey dedupe); a run that fires nothing sends nothing.
 *
 * Money-free by construction: rows carry the alert title + creator name only
 * — the same copy the in-app Alerts page shows — never pay data.
 */
import {
  EMAIL_BRAND,
  emailButton,
  emailEyebrow,
  emailFootnote,
  emailHeading,
  emailParagraph,
  emailShell,
} from "./brand";
import { TREND_ALERT_GROUP } from "@/lib/alerts/creator-trends/catalog";
import type { CreatorTrendAlertType } from "@/lib/alerts/creator-trends/types";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://rippleugc.com";

/** Cap each section so the email stays scannable; the Alerts page has the rest. */
const MAX_ROWS_PER_GROUP = 6;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface DigestAlertRow {
  creatorName: string;
  title: string;
  alertType: CreatorTrendAlertType;
}

export interface CreatorTrendDigestInput {
  orgName: string;
  /** "BRAND" | "COMMUNITY" — picks the alerts-page link + wording. */
  orgType: string;
  fired: DigestAlertRow[];
}

function sectionHtml(
  label: string,
  color: string,
  rows: DigestAlertRow[],
): string {
  if (rows.length === 0) return "";
  const shown = rows.slice(0, MAX_ROWS_PER_GROUP);
  const overflow = rows.length - shown.length;
  const items = shown
    .map(
      (r) =>
        `<tr><td style="padding:7px 0;border-bottom:1px solid ${EMAIL_BRAND.border};font-size:14px;line-height:1.45;color:${EMAIL_BRAND.body};"><span style="color:${EMAIL_BRAND.ink};font-weight:600;">${escapeHtml(r.creatorName)}</span> — ${escapeHtml(r.title)}</td></tr>`,
    )
    .join("");
  const more =
    overflow > 0
      ? `<tr><td style="padding:7px 0;font-size:12px;color:${EMAIL_BRAND.faint};">…and ${overflow} more</td></tr>`
      : "";
  return `<p style="margin:20px 0 4px;color:${color};font-size:12px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;">${label}</p><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${items}${more}</table>`;
}

/**
 * Build the digest subject + HTML. Caller guarantees `fired.length > 0`
 * (zero-alert runs never reach the template).
 */
export function buildCreatorTrendDigestEmail(
  input: CreatorTrendDigestInput,
): { subject: string; html: string } {
  const wins = input.fired.filter(
    (r) => TREND_ALERT_GROUP[r.alertType] === "WINS",
  );
  const attention = input.fired.filter(
    (r) => TREND_ALERT_GROUP[r.alertType] !== "WINS",
  );

  const total = input.fired.length;
  const parts: string[] = [];
  if (attention.length > 0) {
    parts.push(
      `${attention.length} need${attention.length === 1 ? "s" : ""} attention`,
    );
  }
  if (wins.length > 0) {
    parts.push(`${wins.length} win${wins.length === 1 ? "" : "s"}`);
  }
  const subject = `${total} creator alert${total === 1 ? "" : "s"}: ${parts.join(", ")}`;

  const isCommunity = input.orgType === "COMMUNITY";
  const alertsUrl = `${APP_URL}${isCommunity ? "/community/alerts" : "/brand/alerts"}`;
  const noun = isCommunity ? "community" : "roster";

  const inner = [
    emailEyebrow(),
    emailHeading("Creator trend alerts"),
    emailParagraph(
      `Last night's evaluation flagged ${total} trend shift${total === 1 ? "" : "s"} across the creators in your ${noun} — here's the quick read.`,
    ),
    // Needs-attention first: the actionable half is the reason to open the
    // email; wins close it on a high note.
    sectionHtml("Needs attention", EMAIL_BRAND.warning, attention),
    sectionHtml("Wins", EMAIL_BRAND.success, wins),
    `<div style="margin-top:20px;">${emailButton(escapeHtml(alertsUrl), "Review alerts")}</div>`,
    emailFootnote(
      `You're receiving this because creator trend alerts fired for ${escapeHtml(input.orgName)}. Each alert includes the numbers and a suggested next step on the Alerts page.`,
    ),
  ].join("");

  return { subject, html: emailShell(inner) };
}
