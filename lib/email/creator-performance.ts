/**
 * Weekly creator performance check-in email — sent BY the 06:15 UTC
 * `worker/creator-performance-emails.ts` cron when at least one trend rule
 * (lib/alerts/creator-trends) fired for the creator, in EITHER direction:
 *  - decline-only weeks (MOMENTUM_DECLINE, AVG_VIEWS_DECLINE,
 *    CADENCE_COLLAPSE, GOING_DORMANT, ENGAGEMENT_DECLINE) keep the coaching
 *    tone,
 *  - win-only weeks (MOMENTUM_SURGE, ENGAGEMENT_SURGE, BREAKOUT_POST,
 *    CONSISTENCY_MILESTONE) are pure celebration: green/up graphics, the
 *    surging or breakout post's video card, keep-it-going motivation,
 *  - mixed weeks send ONE email leading with the wins, then a single
 *    "one thing to tighten up" section for the declines.
 * Always one email per creator per ISO week via the outbox messageKey
 * `creator-performance:{userId}:{isoWeekLabel}`.
 *
 * This is a MOTIVATIONAL email, not an alert dump: encouraging subjects, big
 * week-over-week delta numbers, simple table-based comparison bars
 * (email-safe HTML only), the creator's standout (win weeks) or latest
 * (decline weeks) post as a video card, and per-type copy with concrete
 * next actions.
 *
 * Copy rule (owner mandate): NO em dashes or en dashes anywhere. The trend
 * catalog's stored alert copy uses them, so this module writes its OWN
 * creator-facing copy instead of reusing `buildAlertCopy`.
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

/** The win-side trend alert types this email celebrates. */
export const PERFORMANCE_WIN_TYPES = [
  "MOMENTUM_SURGE",
  "ENGAGEMENT_SURGE",
  "BREAKOUT_POST",
  "CONSISTENCY_MILESTONE",
] as const;

export type PerformanceWinType = (typeof PERFORMANCE_WIN_TYPES)[number];

export function isPerformanceWinType(
  type: string,
): type is PerformanceWinType {
  return (PERFORMANCE_WIN_TYPES as readonly string[]).includes(type);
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

/** Short human label per win type, used on the celebration section chips. */
const WIN_LABEL: Record<PerformanceWinType, string> = {
  MOMENTUM_SURGE: "Views surging",
  ENGAGEMENT_SURGE: "Engagement climbing",
  BREAKOUT_POST: "Breakout post",
  CONSISTENCY_MILESTONE: "Posting streak",
};

/**
 * Per-win keep-it-going copy: 2 to 3 sentences each, concrete "double down"
 * advice, pure celebration. NO em dashes or en dashes.
 */
const WIN_MOTIVATION: Record<PerformanceWinType, string> = {
  MOMENTUM_SURGE:
    "Your views jumped big this week, and momentum like this is earned, not lucky. Double down on the exact format, topic, and posting time behind the spike, and ship two more posts in that style while the algorithm is pushing you. Riding a hot streak beats starting a new one.",
  ENGAGEMENT_SURGE:
    "More of your viewers are liking and commenting, which means your hooks and prompts are landing. Double down on the call to action that sparked the conversation, and reply to comments fast to keep the thread alive. An engaged audience is the strongest signal you can send the algorithm.",
  BREAKOUT_POST:
    "One of your posts broke way past your usual numbers, and breakouts are a recipe, not an accident. Study the hook, the topic, and the format that made it pop, then film a direct follow up while new viewers are still arriving. A fast sequel is the easiest win in content.",
  CONSISTENCY_MILESTONE:
    "You posted every single day for a week straight, and consistency like that compounds. Protect the streak: keep two or three ready to post clips on deck so a busy day never breaks the chain. Showing up daily is how accounts go from steady to unstoppable.",
};

/** One fired decline, already filtered to the decline-side types. */
export interface PerformanceDecline {
  alertType: PerformanceDeclineType;
}

/** One fired win, already filtered to the win-side types. */
export interface PerformanceWin {
  alertType: PerformanceWinType;
}

/** Week-over-week aggregates rendered as the "graphics" block. */
export interface PerformanceWeekStats {
  recentViews: number;
  /**
   * The week before at the SAME age (views as they stood 7 days ago). Null
   * when not known for enough of those videos: the email then shows no views
   * comparison rather than one against older, longer-grown posts.
   */
  priorViews: number | null;
  recentVideos: number;
  priorVideos: number;
}

export interface CreatorPerformanceEmailInput {
  creatorName: string | null;
  /** Fired win types (celebrated first). Empty on decline-only weeks. */
  wins: PerformanceWin[];
  /** Fired decline types (coached after wins). Empty on win-only weeks. */
  declines: PerformanceDecline[];
  stats: PerformanceWeekStats;
  /**
   * Post card: the surging/breakout post on win weeks, otherwise the latest
   * post; null when the creator has no posts to show.
   */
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
  if (stats.priorViews === null) return "";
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

/** Green chip + keep-it-going paragraph for one fired win type. */
function winSection(type: PerformanceWinType): string {
  return `<div style="margin:14px 0 0;"><span style="display:inline-block;padding:3px 10px;border-radius:999px;background:#d1fae5;border:1px solid #a7f3d0;color:${EMAIL_BRAND.success};font-size:11px;font-weight:700;letter-spacing:0.4px;">${WIN_LABEL[type]}</span><p style="margin:8px 0 0;color:${EMAIL_BRAND.body};font-size:14px;line-height:1.55;">${WIN_MOTIVATION[type]}</p></div>`;
}

/** Small uppercase section label (card / wins / declines blocks). */
function sectionLabel(text: string): string {
  return `<p style="margin:20px 0 0;color:${EMAIL_BRAND.faint};font-size:12px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;">${text}</p>`;
}

/**
 * Build the weekly check-in subject + HTML. Caller guarantees at least one
 * win or decline fired (quiet creators never reach the template). Three
 * tones share one shell:
 *  - win-only: pure celebration (green chips, keep-it-going motivation),
 *  - decline-only: the original coaching tone, unchanged,
 *  - mixed: ONE email leading with the wins, then a single "one thing to
 *    tighten up" section for the declines.
 */
export function buildCreatorPerformanceEmail(
  input: CreatorPerformanceEmailInput,
): { subject: string; html: string } {
  const firstName = (input.creatorName ?? "").trim().split(/\s+/)[0] || null;
  const greetingName = firstName ? escapeHtml(firstName) : "there";

  // De-duplicate types defensively, preserving first-seen order.
  const winTypes = [...new Set(input.wins.map((w) => w.alertType))].filter(
    isPerformanceWinType,
  );
  const declineTypes = [
    ...new Set(input.declines.map((d) => d.alertType)),
  ].filter(isPerformanceDeclineType);
  const hasWins = winTypes.length > 0;
  const hasDeclines = declineTypes.length > 0;

  // Declines like ENGAGEMENT_DECLINE / CADENCE_COLLAPSE / GOING_DORMANT can
  // fire while total views are flat or up, so the decline-only framing must
  // not claim a views dip unless views actually dropped week over week.
  const viewsDropped =
    input.stats.priorViews !== null && input.stats.recentViews < input.stats.priorViews;

  const subject =
    hasWins && hasDeclines
      ? "Big wins this week, plus one thing to tighten up"
      : hasWins
        ? "You're on a roll: big wins this week"
        : viewsDropped
          ? "Your weekly performance check-in: time to bounce back"
          : "Your weekly performance check-in: one thing to tighten up";

  const heading =
    hasWins && hasDeclines
      ? "Wins first, then one fix"
      : hasWins
        ? "You're on a roll"
        : "Your weekly check-in";

  const greeting =
    hasWins && hasDeclines
      ? `Hey ${greetingName}, you put real wins on the board this week, so let us start there. There is also one thing to tighten up, and it is a quick fix. Momentum first, polish second.`
      : hasWins
        ? `Hey ${greetingName}, what a week. Your numbers moved the right way, and that is no accident. Here is what is working, and exactly how to keep it rolling.`
        : viewsDropped
          ? `Hey ${greetingName}, last week dipped a little, and that is completely normal. Here is the honest picture, plus exactly what to do next. Small adjustments this week can flip these numbers fast.`
          : input.stats.priorViews === null
            ? `Hey ${greetingName}, one habit slipped a little this week. Here is the honest picture, plus exactly what to do next. A small adjustment now keeps your momentum safe.`
            : `Hey ${greetingName}, your views are holding steady, but one habit slipped a little this week. Here is the honest picture, plus exactly what to do next. A small adjustment now keeps your momentum safe.`;

  const inner = [
    emailEyebrow(),
    emailHeading(heading),
    emailParagraph(greeting),
    deltaHeadline(input.stats),
    input.stats.priorViews === null
      ? ""
      : comparisonBars("Views", input.stats.recentViews, input.stats.priorViews),
    comparisonBars(
      "Posts published",
      input.stats.recentVideos,
      input.stats.priorVideos,
    ),
    input.videoCard
      ? `${sectionLabel(hasWins ? "Your standout post" : "Your latest post")}${emailVideoCard(input.videoCard)}`
      : "",
    hasWins ? sectionLabel("Keep it going") : "",
    ...winTypes.map(winSection),
    hasDeclines
      ? sectionLabel(
          hasWins ? "One thing to tighten up" : "This week's game plan",
        )
      : "",
    ...declineTypes.map(coachingSection),
    `<div style="margin-top:20px;">${emailButton(escapeHtml(`${APP_URL}/dashboard`), "Open my dashboard")}</div>`,
    emailFootnote(
      "You are receiving this weekly check-in because performance emails are enabled in your RippleUGC settings. You can turn them off any time under Settings, Email notifications.",
    ),
  ].join("");

  return { subject, html: emailShell(inner) };
}
