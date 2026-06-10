/**
 * Weekly creator performance check-in email — sent BY the 06:15 UTC
 * `worker/creator-performance-emails.ts` cron when at least one DECLINE
 * trend rule (lib/alerts/creator-trends) fired for the creator. One email
 * per creator per ISO week via the outbox messageKey
 * `creator-performance:{userId}:{isoWeekLabel}`.
 *
 * This is a MOTIVATIONAL coaching email, not an alert dump: encouraging
 * subject, big week-over-week delta numbers, simple table-based comparison
 * bars (email-safe HTML only), the creator's latest post as a video card,
 * and per-decline coaching copy with concrete next actions.
 *
 * Copy rule (owner mandate): NO em dashes or en dashes anywhere. The trend
 * catalog's stored alert copy uses them, so this module writes its OWN
 * creator-facing coaching copy instead of reusing `buildAlertCopy`.
 *
 * Money-free by construction: views and post counts only.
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
import {
  emailVideoCard,
  escapeHtml,
  type EmailVideoCardInput,
} from "./video-card";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://rippleugc.com";

/** The decline-side trend alert types this email coaches on. */
export const PERFORMANCE_DECLINE_TYPES = [
  "MOMENTUM_DECLINE",
  "AVG_VIEWS_DECLINE",
  "CADENCE_COLLAPSE",
  "GOING_DORMANT",
  "ENGAGEMENT_DECLINE",
] as const;

export type PerformanceDeclineType =
  (typeof PERFORMANCE_DECLINE_TYPES)[number];

export function isPerformanceDeclineType(
  type: string,
): type is PerformanceDeclineType {
  return (PERFORMANCE_DECLINE_TYPES as readonly string[]).includes(type);
}

/**
 * Deterministic ISO-8601 week label (UTC), e.g. "2026-W24". Used as the
 * weekly dedupe segment of the outbox messageKey: every run inside the same
 * ISO week computes the same label, so the outbox unique key caps the email
 * at one per creator per calendar week.
 */
export function isoWeekLabel(date: Date): string {
  // Shift to the nearest Thursday: ISO weeks belong to the year containing
  // their Thursday, and week 1 is the week with the year's first Thursday.
  const d = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const isoDay = d.getUTCDay() === 0 ? 7 : d.getUTCDay(); // Mon=1 .. Sun=7
  d.setUTCDate(d.getUTCDate() + 4 - isoDay);
  const isoYear = d.getUTCFullYear();
  const yearStart = Date.UTC(isoYear, 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

/** Short human label per decline type, used on the coaching section chips. */
const DECLINE_LABEL: Record<PerformanceDeclineType, string> = {
  MOMENTUM_DECLINE: "Views dipped",
  AVG_VIEWS_DECLINE: "Average views dipped",
  CADENCE_COLLAPSE: "Posting slowed down",
  GOING_DORMANT: "Time to post again",
  ENGAGEMENT_DECLINE: "Engagement cooled off",
};

/**
 * Per-decline coaching copy: 2 to 3 sentences each, concrete next actions,
 * never blaming, always pointing forward. NO em dashes or en dashes.
 */
const DECLINE_COACHING: Record<PerformanceDeclineType, string> = {
  MOMENTUM_DECLINE:
    "Every creator has slower weeks, and this one is just data, not a verdict. Rewatch your two best posts from the last month and note the hook, the pacing, and the posting time, then recreate that recipe this week. One strong post is usually all it takes to swing the curve back up.",
  AVG_VIEWS_DECLINE:
    "Your average views per post slipped, which usually means the format drifted, not that your audience left. Pick your highest performing format and post two more in that exact style this week. Doubling down on what already worked is the fastest way to lift the average back up.",
  CADENCE_COLLAPSE:
    "Your posting pace dropped this week, and consistency is the one lever you fully control. Block 30 minutes today to batch two or three quick takes so you always have something ready to publish. Even one post in the next 48 hours puts you right back in rhythm.",
  GOING_DORMANT:
    "It has been a while since your last post, and the algorithm rewards showing up again fast. Do not aim for perfect: film one simple, low pressure post today and ship it. Your next upload restarts the flywheel, and momentum builds from there.",
  ENGAGEMENT_DECLINE:
    "Views are landing but fewer people are liking and commenting, which is a hook and prompt problem, not a you problem. End your next post with one direct question your viewers can answer in a comment, and reply to the first few comments quickly. Conversation trains the algorithm to push you further.",
};

/** One fired decline, already filtered to the decline-side types. */
export interface PerformanceDecline {
  alertType: PerformanceDeclineType;
}

/** Week-over-week aggregates rendered as the "graphics" block. */
export interface PerformanceWeekStats {
  recentViews: number;
  priorViews: number;
  recentVideos: number;
  priorVideos: number;
}

export interface CreatorPerformanceEmailInput {
  creatorName: string | null;
  declines: PerformanceDecline[];
  stats: PerformanceWeekStats;
  /** Latest post card; null when the creator has no posts to show. */
  videoCard: EmailVideoCardInput | null;
}

const fmtNum = (n: number): string => n.toLocaleString("en-US");

/** Signed percent delta vs prior, or null when prior is 0. */
function pctDelta(recent: number, prior: number): number | null {
  if (prior === 0) return null;
  return Math.round(((recent - prior) / prior) * 100);
}

/** Big delta number block (e.g. "-62% views week over week"). */
function deltaHeadline(stats: PerformanceWeekStats): string {
  const delta = pctDelta(stats.recentViews, stats.priorViews);
  if (delta === null) return "";
  const color = delta < 0 ? EMAIL_BRAND.warning : EMAIL_BRAND.success;
  const sign = delta > 0 ? "+" : "";
  return `<p style="margin:18px 0 2px;font-size:40px;font-weight:800;color:${color};line-height:1;">${sign}${delta}%</p><p style="margin:0 0 8px;color:${EMAIL_BRAND.faint};font-size:12px;font-weight:600;letter-spacing:0.6px;text-transform:uppercase;">views vs the week before</p>`;
}

/**
 * One table-based horizontal comparison bar pair: last week vs the week
 * before. Widths are proportional to the larger value; zero-zero rows render
 * hairline bars so the row never looks broken.
 */
function comparisonBars(
  label: string,
  recent: number,
  prior: number,
): string {
  const max = Math.max(recent, prior, 1);
  const recentPct = Math.max(2, Math.round((recent / max) * 100));
  const priorPct = Math.max(2, Math.round((prior / max) * 100));
  const row = (
    chipLabel: string,
    value: number,
    pct: number,
    color: string,
  ): string =>
    `<tr><td width="92" style="padding:3px 8px 3px 0;font-size:11px;color:${EMAIL_BRAND.faint};white-space:nowrap;">${chipLabel}</td><td style="padding:3px 0;"><table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td width="${pct}%" style="background:${color};border-radius:4px;height:10px;font-size:0;line-height:0;">&nbsp;</td><td style="padding-left:8px;font-size:12px;font-weight:700;color:${EMAIL_BRAND.ink};white-space:nowrap;">${fmtNum(value)}</td><td width="100%"></td></tr></table></td></tr>`;
  return `<p style="margin:14px 0 4px;color:${EMAIL_BRAND.ink};font-size:13px;font-weight:700;">${label}</p><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${row("Last week", recent, recentPct, EMAIL_BRAND.accent)}${row("Week before", prior, priorPct, EMAIL_BRAND.border)}</table>`;
}

/** Colored chip + coaching paragraph for one fired decline type. */
function coachingSection(type: PerformanceDeclineType): string {
  return `<div style="margin:14px 0 0;"><span style="display:inline-block;padding:3px 10px;border-radius:999px;background:#fef3c7;border:1px solid #fde68a;color:${EMAIL_BRAND.warning};font-size:11px;font-weight:700;letter-spacing:0.4px;">${DECLINE_LABEL[type]}</span><p style="margin:8px 0 0;color:${EMAIL_BRAND.body};font-size:14px;line-height:1.55;">${DECLINE_COACHING[type]}</p></div>`;
}

/**
 * Build the weekly check-in subject + HTML. Caller guarantees
 * `declines.length > 0` (no-decline creators never reach the template).
 */
export function buildCreatorPerformanceEmail(
  input: CreatorPerformanceEmailInput,
): { subject: string; html: string } {
  const subject = "Your weekly performance check-in: time to bounce back";

  const firstName = (input.creatorName ?? "").trim().split(/\s+/)[0] || null;
  const greetingName = firstName ? escapeHtml(firstName) : "there";

  // De-duplicate types defensively, preserving first-seen order.
  const types = [...new Set(input.declines.map((d) => d.alertType))].filter(
    isPerformanceDeclineType,
  );

  const inner = [
    emailEyebrow(),
    emailHeading("Your weekly check-in"),
    emailParagraph(
      `Hey ${greetingName}, last week dipped a little, and that is completely normal. Here is the honest picture, plus exactly what to do next. Small adjustments this week can flip these numbers fast.`,
    ),
    deltaHeadline(input.stats),
    comparisonBars("Views", input.stats.recentViews, input.stats.priorViews),
    comparisonBars(
      "Posts published",
      input.stats.recentVideos,
      input.stats.priorVideos,
    ),
    input.videoCard
      ? `<p style="margin:20px 0 0;color:${EMAIL_BRAND.faint};font-size:12px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;">Your latest post</p>${emailVideoCard(input.videoCard)}`
      : "",
    `<p style="margin:20px 0 0;color:${EMAIL_BRAND.faint};font-size:12px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;">This week's game plan</p>`,
    ...types.map(coachingSection),
    `<div style="margin-top:20px;">${emailButton(escapeHtml(`${APP_URL}/dashboard`), "Open my dashboard")}</div>`,
    emailFootnote(
      "You are receiving this weekly check-in because performance emails are enabled in your RippleUGC settings. You can turn them off any time under Settings, Email notifications.",
    ),
  ].join("");

  return { subject, html: emailShell(inner) };
}
