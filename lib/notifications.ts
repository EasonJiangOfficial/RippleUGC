/**
 * User-facing email senders.
 *
 * Post-mortem #12 (codex revision): the user-facing senders below
 * (`sendFailureEmail`, `sendPostSuccessEmail`, `sendTokenExpiryEmail`,
 * `sendTrialBudgetEmail`) write to the EmailOutbox table — they do
 * NOT call Resend / SES directly. A separate worker (`worker/email-outbox.ts`)
 * drains the outbox via the codex-revised provider chain. Each sender
 * computes a deterministic `messageKey` so a retry from the caller
 * (queue retry, manual re-trigger, etc.) is collapsed by the outbox's
 * unique-key dedup — no double-send.
 *
 * The verification + password-reset senders still send synchronously.
 * Reason: they're called on the request hot path of sign-up / password
 * reset, where a 60-second delay is unacceptable — the user is staring at
 * the screen waiting for the code. Those flows accept double-send risk
 * (the code itself idempotent — re-sending the same code does no harm) in
 * exchange for the latency. They go through sendEmailNow (the outbox's
 * Resend→SES provider chain + bounded retry), which throws on failure —
 * never the raw Resend SDK, whose `{ data, error }` result silently
 * swallows API errors when unchecked.
 */
import { prisma } from "@/lib/prisma";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { enqueueEmail, normaliseEmail } from "@/lib/email/outbox";
import { sendEmailNow } from "@/lib/email/direct-send";
import {
  EMAIL_BRAND,
  emailShell,
  emailEyebrow,
  emailHeading,
  emailButton,
  emailFootnote,
} from "@/lib/email/brand";
import { signRetryToken } from "@/lib/posts/retry-token";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";
import { appUrl } from "@/lib/email/app-url";
import { formatHandle } from "@/lib/platform-display";

// ─── Suppression helper ─────────────────────────────────────────────────────

/**
 * Skip-send if the recipient's email delivery status is non-"ok" (bounced
 * or complained — set by the Resend webhook). Returns true when we should
 * skip enqueueing. Always lowercases the address before the lookup (codex
 * revision of #13).
 */
async function isSuppressed(to: string): Promise<boolean> {
  try {
    const normalised = normaliseEmail(to);
    const user = await prisma.user.findUnique({
      where: { email: normalised },
      select: { emailDeliveryStatus: true },
    });
    if (!user) return false;
    if (user.emailDeliveryStatus !== "ok") {
      console.log(
        `[notifications] Skipping email to ${normalised} — status=${user.emailDeliveryStatus}`,
      );
      return true;
    }
    return false;
  } catch (err) {
    // A suppression-lookup failure must not block legit email — fall
    // open. The outbox worker will re-check the User row before sending.
    console.error("[notifications] Suppression lookup failed:", err);
    return false;
  }
}

/** Bucket a Date into a YYYY-MM-DD string so daily idempotency keys collapse
 *  multiple sends within the same day. */
function dayBucket(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

// ─── Verification + password reset (synchronous — request hot path) ─────────
// Direct ≠ raw SDK: sendEmailNow walks the SAME Resend→SES provider chain as
// the outbox with a bounded retry, and THROWS when the chain is exhausted.
// (The old code awaited the Resend SDK and ignored its `{ data, error }`
// result — the SDK doesn't throw on API errors, so a rate-limited send looked
// successful and the user waited for a code that was never sent.)

export async function sendVerificationEmail(to: string, code: string): Promise<void> {
  await sendEmailNow({
    to,
    subject: "Your RippleUGC verification code",
    html: emailShell(
      `${emailEyebrow()}
       ${emailHeading("Verify your email")}
       <p style="color:${EMAIL_BRAND.body};margin:0 0 24px;line-height:1.55;font-size:15px;">Enter this code to complete your sign up. It expires in 15 minutes.</p>
       <div style="background:${EMAIL_BRAND.surface};border:1px solid ${EMAIL_BRAND.border};border-radius:12px;padding:24px;text-align:center;font-size:36px;font-weight:700;letter-spacing:12px;color:${EMAIL_BRAND.ink};">
         ${code}
       </div>
       ${emailFootnote("If you didn't create an account, you can ignore this email.")}`,
      480,
    ),
    messageKey: `verify-code-${to}-${code}`,
  });
}

export async function sendPasswordResetEmail(to: string, code: string): Promise<void> {
  await sendEmailNow({
    to,
    subject: "Reset your RippleUGC password",
    html: emailShell(
      `${emailEyebrow()}
       ${emailHeading("Reset your password")}
       <p style="color:${EMAIL_BRAND.body};margin:0 0 24px;line-height:1.55;font-size:15px;">Enter this code to set a new password. It expires in 15 minutes.</p>
       <div style="background:${EMAIL_BRAND.surface};border:1px solid ${EMAIL_BRAND.border};border-radius:12px;padding:24px;text-align:center;font-size:36px;font-weight:700;letter-spacing:12px;color:${EMAIL_BRAND.ink};">
         ${code}
       </div>
       ${emailFootnote("If you didn't request a password reset, you can ignore this email.")}`,
      480,
    ),
    messageKey: `reset-code-${to}-${code}`,
  });
}

// ─── Token expiry (outbox) ──────────────────────────────────────────────────

interface ExpiringAccount {
  platform: string;
  username: string;
  daysUntilExpiry: number;
}

function renderTokenExpiryHtml(accounts: ExpiringAccount[]): string {
  const accountRows = accounts
    .map(
      (a) =>
        `<tr>
          <td style="padding:10px 12px;border-bottom:1px solid ${EMAIL_BRAND.border};color:${EMAIL_BRAND.ink};">${a.platform}</td>
          <td style="padding:10px 12px;border-bottom:1px solid ${EMAIL_BRAND.border};color:${EMAIL_BRAND.body};">${formatHandle(a.username)}</td>
          <td style="padding:10px 12px;border-bottom:1px solid ${EMAIL_BRAND.border};color:${a.daysUntilExpiry <= 1 ? EMAIL_BRAND.danger : EMAIL_BRAND.warning};font-weight:600;">${a.daysUntilExpiry <= 0 ? "Expired" : `${a.daysUntilExpiry} day(s)`}</td>
        </tr>`,
    )
    .join("");

  // The standalone /accounts route was deleted in the Auto Poster redesign
  // (D5) — the surface is a modal now. A bare "/accounts" here is a 404 in a
  // real outgoing email. See lib/accounts-surface.ts.
  const url = `${appUrl()}${ACCOUNTS_SURFACE_PATH}`;

  return emailShell(
    `${emailEyebrow()}
     ${emailHeading("Account token expiring")}
     <p style="color:${EMAIL_BRAND.body};margin:0 0 20px;line-height:1.55;font-size:15px;">The following connected account(s) have tokens that are expiring soon or have already expired. Reconnect them to keep posting.</p>
     <table style="width:100%;border-collapse:collapse;background:${EMAIL_BRAND.surface};border:1px solid ${EMAIL_BRAND.border};border-radius:8px;overflow:hidden;font-size:14px;">
       <thead>
         <tr style="background:${EMAIL_BRAND.headerBg};color:${EMAIL_BRAND.body};">
           <th style="padding:8px 12px;text-align:left;font-weight:600;">Platform</th>
           <th style="padding:8px 12px;text-align:left;font-weight:600;">Account</th>
           <th style="padding:8px 12px;text-align:left;font-weight:600;">Expires In</th>
         </tr>
       </thead>
       <tbody>${accountRows}</tbody>
     </table>
     ${emailButton(url, "Reconnect accounts")}
     ${emailFootnote("You're receiving this because one or more of your linked social accounts need to be re-authenticated.")}`,
    520,
  );
}

/**
 * Enqueue the daily token-expiry alert. Resolves on outbox enqueue, NOT
 * on actual delivery — the email-outbox worker drains every 60 s.
 *
 * Idempotency: `token-expiry:<lowercased-email>:<YYYY-MM-DD>` so the
 * daily cron's at-most-once retry cannot double-send.
 */
export async function sendTokenExpiryEmail(
  to: string,
  accounts: ExpiringAccount[],
): Promise<void> {
  if (await isSuppressed(to)) return;
  const messageKey = `token-expiry:${normaliseEmail(to)}:${dayBucket()}`;
  await enqueueEmail({
    messageKey,
    to,
    subject: "⚠️ Your connected account(s) need attention",
    html: renderTokenExpiryHtml(accounts),
  });
}

// ─── Trial budget spent (outbox) ────────────────────────────────────────────
//
// ═══ THIS REPLACED `sendTrialExpiryEmail` (owner ruling, 2026-08-15) ════════
// Verbatim: *"for trial contradctions fix them it should be 5 free psots"*.
// The trial has no clock, so BOTH old variants were false statements sent to a
// real inbox:
//   · a countdown subject line promising the trial ran out in N more days —
//     nothing runs out on a date, so there was no N to render.
//   · a week-long-trial-is-over subject line, sent purely on
//     `trialEndsAt <= now`, which told creators whose trial was very much
//     alive that it was finished.
// ⚠️ Those two subject lines are DELIBERATELY not quoted verbatim here.
// app/__tests__/trial-copy.test.ts scans this file's RAW source (comments
// included) for a day-count trial claim, which is the right strictness for a
// file that renders email bodies — so the retired copy is described, never
// retyped.
// There is exactly ONE moment left that is worth an email and true when it is
// sent: the 5th video has gone out and the account owes a decision. That is
// what this sends, and it is the whole of what it sends. The "ending soon"
// variant is DELETED rather than softened — with no clock there is nothing to
// warn about in advance.

function renderTrialBudgetHtml(postsLeft: number): {
  subject: string;
  html: string;
} {
  const url = `${appUrl()}/pricing`;

  // ⚠️ POSTS, NOT DAYS — owner ruling 2026-08-15: the trial is
  // TRIAL_FREE_POSTS posted videos and has NO time limit. This email used to
  // say "your trial expires in N days", which was the loudest of the surfaces
  // that lied: it named a deadline the product no longer has.
  const isSpent = postsLeft <= 0;
  const videos = `${postsLeft} free video${postsLeft === 1 ? "" : "s"}`;

  const subject = isSpent
    ? "You have used all your free RippleUGC posts"
    : `You have ${videos} left on RippleUGC`;

  const headline = isSpent
    ? `You have posted all ${TRIAL_FREE_POSTS} of your free videos`
    : `${videos} left in your free trial`;

  const body = isSpent
    ? `Your free trial covered ${TRIAL_FREE_POSTS} posted videos and they are all out. Choose a plan to keep scheduling and publishing posts.`
    : "Choose a plan now to keep full access to scheduling, UGC deals, and publishing without a break.";

  return {
    subject,
    html: emailShell(
      `${emailEyebrow()}
       ${emailHeading(headline)}
       <p style="color:${EMAIL_BRAND.body};margin:0 0 20px;line-height:1.55;font-size:15px;">${body}</p>
       ${emailButton(url, "Choose a plan")}
       ${emailFootnote("You're receiving this because your RippleUGC free trial is nearly used up.")}`,
      480,
    ),
  };
}

/**
 * Enqueue the trial-budget email. Resolves on outbox enqueue, NOT on actual
 * delivery — the email-outbox worker drains every 60 s.
 *
 * ⚠️ IDEMPOTENCY IS KEYED ON THE REMAINING COUNT, NOT ON THE DAY, AND THAT IS
 * THE POINT. The old key was `trial-expiry:<email>:<YYYY-MM-DD>`, which
 * collapsed a second tick within one day — safe only because the cron that fed
 * it selected a ±24h window around `trialEndsAt`, so it could fire on at most
 * two days. With the clock deleted there is no such window: "the budget is
 * spent" is a STANDING condition, and a daily key would mail the same creator
 * every morning until they decided. Keying on `postsLeft` sends each threshold
 * exactly once, ever.
 */
export async function sendTrialBudgetEmail(
  to: string,
  postsLeft: number,
): Promise<void> {
  if (await isSuppressed(to)) return;
  const { subject, html } = renderTrialBudgetHtml(postsLeft);
  const messageKey = `trial-posts:${normaliseEmail(to)}:${Math.max(0, postsLeft)}`;
  await enqueueEmail({ messageKey, to, subject, html });
}

// ─── Post publish emails ────────────────────────────────────────────────────
//
// Two user-facing emails fired by the worker after a ScheduledPost finalises:
//   • success — every target landed PUBLISHED
//   • failure — at least one target landed FAILED / unresolved (the post
//     itself ended as FAILED or PARTIALLY_PUBLISHED)
//
// Both render a per-target breakdown (platform glyph + @username + status +
// optional deep-link to the live post). Glyphs are inline SVG so Gmail's
// remote-image blocking can't strip them.

export interface TargetSummary {
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";
  username: string;
  status: "PUBLISHED" | "FAILED" | "CANCELLED" | "PUBLISHING";
  platformPostId: string | null;
  /**
   * PostTarget row id — required to mint the one-click retry link in the
   * failure email. Optional for backwards-compat with existing callers /
   * tests that don't render a retry button (success email, 2-arg failure).
   */
  targetId?: string;
}

/**
 * Deep-link to the live post on the target platform. Returns null when the
 * post never made it live (failed/cancelled/still-publishing) or when the
 * platform-post id is missing.
 */
export function buildPostDeepLink(t: TargetSummary): string | null {
  if (t.status !== "PUBLISHED" || !t.platformPostId) return null;
  switch (t.platform) {
    case "INSTAGRAM":
      return `https://www.instagram.com/p/${t.platformPostId}/`;
    case "TIKTOK":
      return `https://www.tiktok.com/@${t.username}/video/${t.platformPostId}`;
    case "YOUTUBE":
      return `https://www.youtube.com/shorts/${t.platformPostId}`;
    case "FACEBOOK":
      // Published via PFM placement "reels" — the public Reel URL.
      return `https://www.facebook.com/reel/${t.platformPostId}`;
  }
}

// Inline 14px SVG glyphs so the email renders without remote images (Gmail
// strips remote <img> tags by default). Kept monochrome and currentColor so
// they inherit the per-row text colour.
function platformGlyph(platform: TargetSummary["platform"]): string {
  switch (platform) {
    case "INSTAGRAM":
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;"><rect x="2" y="2" width="20" height="20" rx="5" ry="5"></rect><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"></path><line x1="17.5" y1="6.5" x2="17.51" y2="6.5"></line></svg>`;
    case "TIKTOK":
      return `<svg width="14" height="14" viewBox="0 0 448 512" fill="currentColor" style="vertical-align:middle;"><path d="M448 209.91a210.06 210.06 0 0 1-122.77-39.25v178.72A162.55 162.55 0 1 1 185 188.31v89.89a74.62 74.62 0 1 0 52.23 71.18V0h88a121.18 121.18 0 0 0 1.86 22.17A122.18 122.18 0 0 0 381 102.39a121.43 121.43 0 0 0 67 20.14z"/></svg>`;
    case "YOUTUBE":
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="vertical-align:middle;"><path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.6 3.6 12 3.6 12 3.6s-7.6 0-9.4.5A3 3 0 0 0 .5 6.2 31 31 0 0 0 0 12a31 31 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.8.5 9.4.5 9.4.5s7.6 0 9.4-.5a3 3 0 0 0 2.1-2.1A31 31 0 0 0 24 12a31 31 0 0 0-.5-5.8zM9.6 15.6V8.4l6.3 3.6-6.3 3.6z"/></svg>`;
    case "FACEBOOK":
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="vertical-align:middle;"><path d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.09 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.7 4.53-4.7 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.09 24 18.1 24 12.07z"/></svg>`;
  }
}

function platformLabel(platform: TargetSummary["platform"]): string {
  switch (platform) {
    case "INSTAGRAM":
      return "Instagram";
    case "TIKTOK":
      return "TikTok";
    case "YOUTUBE":
      return "YouTube";
    case "FACEBOOK":
      return "Facebook";
  }
}

interface StatusVisual {
  glyph: string;
  label: string;
  color: string;
}

function statusVisual(status: TargetSummary["status"]): StatusVisual {
  switch (status) {
    case "PUBLISHED":
      return { glyph: "✅", label: "live", color: EMAIL_BRAND.success };
    case "FAILED":
      return { glyph: "❌", label: "failed", color: EMAIL_BRAND.danger };
    case "CANCELLED":
      return { glyph: "⚠", label: "cancelled", color: EMAIL_BRAND.warning };
    case "PUBLISHING":
      return { glyph: "⏳", label: "still publishing", color: EMAIL_BRAND.faint };
  }
}

// HTML-escape user-controlled strings before they hit the email body. Usernames
// come from connected-account rows that originally flowed through OAuth, but a
// belt-and-braces escape costs nothing and stops a future bug from turning into
// an injected <script> inside someone's inbox.
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Build the one-click retry URL for a single FAILED target. Returns null when
 * we can't (no postId context, no targetId, or the target isn't FAILED) so the
 * caller simply omits the button. The token is HMAC-signed + scoped to this
 * exact (postId, targetId) and expires in 7 days.
 */
export function buildRetryLink(
  scheduledPostId: string,
  t: TargetSummary,
): string | null {
  if (t.status !== "FAILED" || !t.targetId) return null;
  const base = appUrl();
  const token = signRetryToken({ postId: scheduledPostId, targetId: t.targetId });
  return `${base}/api/posts/${scheduledPostId}/retry-link?token=${encodeURIComponent(token)}`;
}

/** Small inline "Retry" pill — rendered next to a FAILED target's status. */
function retryPill(url: string): string {
  return `<a href="${esc(url)}" style="display:inline-block;margin-top:6px;padding:6px 14px;background:${EMAIL_BRAND.accent};color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;font-size:13px;">Retry this post</a>`;
}

// `retryPostId` is only passed for the FAILURE email — when present, each FAILED
// target gets a one-click "Retry" pill. The success email passes nothing, so
// its table is unchanged (no extra column, no buttons).
function renderTargetRow(t: TargetSummary, retryPostId?: string): string {
  const link = buildPostDeepLink(t);
  const status = statusVisual(t.status);
  const usernameCell = link
    ? `<a href="${esc(link)}" style="color:${EMAIL_BRAND.accent};text-decoration:none;font-weight:500;">${esc(formatHandle(t.username))}</a>`
    : `<span style="color:${EMAIL_BRAND.body};">${esc(formatHandle(t.username))}</span>`;
  const retryUrl = retryPostId ? buildRetryLink(retryPostId, t) : null;
  const retryHtml = retryUrl ? `<div>${retryPill(retryUrl)}</div>` : "";
  return `
    <tr>
      <td style="padding:10px 12px;border-bottom:1px solid ${EMAIL_BRAND.border};color:${EMAIL_BRAND.ink};">
        <span style="display:inline-flex;align-items:center;gap:6px;color:${EMAIL_BRAND.faint};">${platformGlyph(t.platform)}<span style="color:${EMAIL_BRAND.ink};font-weight:500;">${platformLabel(t.platform)}</span></span>
      </td>
      <td style="padding:10px 12px;border-bottom:1px solid ${EMAIL_BRAND.border};">${usernameCell}</td>
      <td style="padding:10px 12px;border-bottom:1px solid ${EMAIL_BRAND.border};color:${status.color};white-space:nowrap;">
        <span style="font-weight:600;">${status.glyph} ${status.label}</span>
        ${retryHtml}
      </td>
    </tr>
  `.trim();
}

function renderTargetsTable(targets: TargetSummary[], retryPostId?: string): string {
  if (targets.length === 0) return "";
  return `
    <table style="width:100%;border-collapse:collapse;background:${EMAIL_BRAND.surface};border:1px solid ${EMAIL_BRAND.border};border-radius:8px;overflow:hidden;font-size:14px;margin-top:8px;">
      <thead>
        <tr style="background:${EMAIL_BRAND.headerBg};color:${EMAIL_BRAND.body};">
          <th style="padding:8px 12px;text-align:left;font-weight:600;">Platform</th>
          <th style="padding:8px 12px;text-align:left;font-weight:600;">Account</th>
          <th style="padding:8px 12px;text-align:left;font-weight:600;">Status</th>
        </tr>
      </thead>
      <tbody>${targets.map((t) => renderTargetRow(t, retryPostId)).join("")}</tbody>
    </table>
  `;
}

function greeting(firstName: string | null): string {
  return firstName ? `Hi ${esc(firstName)},` : "Hi,";
}

function emailFooter(): string {
  const settingsUrl = `${appUrl()}/settings`;
  return `
    <p style="color:${EMAIL_BRAND.faint};font-size:12px;margin-top:24px;line-height:1.5;">
      You're receiving this because you have post-publish emails enabled.
      <a href="${esc(settingsUrl)}" style="color:${EMAIL_BRAND.body};text-decoration:underline;">Manage email preferences</a>.
    </p>
  `;
}

interface PostEmailOptions {
  firstName?: string | null;
  /**
   * Cost-dashboard attribution (lib/usage/meter.ts) — the post owner, set on
   * the EmailOutbox row at enqueue so the email-outbox drain can meter the
   * eventual send against this user instead of falling back to
   * system:email-unattributed. Optional so every existing call site keeps
   * compiling unchanged.
   */
  userId?: string;
}

function renderPostSuccessHtml(
  scheduledPostId: string,
  targets: TargetSummary[],
  options: PostEmailOptions,
): { subject: string; html: string } {
  const url = `${appUrl()}/posts/${scheduledPostId}`;
  const publishedCount = targets.filter((t) => t.status === "PUBLISHED").length;
  const platformNoun = publishedCount === 1 ? "platform" : "platforms";
  const subject = `Your post is live on ${publishedCount} ${platformNoun}`;
  return {
    subject,
    html: emailShell(
      `${emailEyebrow()}
       ${emailHeading("Your post is live")}
       <p style="color:${EMAIL_BRAND.body};margin:0 0 16px;line-height:1.55;font-size:15px;">${greeting(options.firstName ?? null)} your scheduled post just went live on ${publishedCount} ${platformNoun}. Tap an account to open the live post.</p>
       ${renderTargetsTable(targets)}
       ${emailButton(esc(url), "View post in RippleUGC")}
       ${emailFooter()}`,
      560,
    ),
  };
}

/**
 * Enqueue the post-publish success email. Resolves on outbox enqueue,
 * NOT on actual delivery — the email-outbox worker drains every 60 s.
 *
 * Idempotency: `post-success:<scheduledPostId>` so a publish-worker
 * retry of an already-PUBLISHED post never double-sends.
 */
export async function sendPostSuccessEmail(
  to: string,
  scheduledPostId: string,
  targets: TargetSummary[],
  options: PostEmailOptions = {},
): Promise<void> {
  if (await isSuppressed(to)) return;
  const { subject, html } = renderPostSuccessHtml(scheduledPostId, targets, options);
  const messageKey = `post-success:${scheduledPostId}`;
  await enqueueEmail({ messageKey, to, subject, html, costOwnerUserId: options.userId });
}

// ─── Warm-up reminder (sent ~5 min before a scheduled post goes live) ────────

export interface ReminderAccount {
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";
  username: string;
}

function reminderFooter(): string {
  const settingsUrl = `${appUrl()}/settings`;
  return `
    <p style="color:${EMAIL_BRAND.faint};font-size:12px;margin-top:24px;line-height:1.5;">
      You're receiving this because warm-up reminders are enabled.
      <a href="${esc(settingsUrl)}" style="color:${EMAIL_BRAND.body};text-decoration:underline;">Manage email preferences</a>.
    </p>
  `;
}

function renderWarmupAccountsList(accounts: ReminderAccount[]): string {
  const rows = accounts
    .map(
      (a) => `
      <tr><td style="padding:5px 0;">
        <span style="display:inline-flex;align-items:center;gap:8px;color:${EMAIL_BRAND.faint};">
          ${platformGlyph(a.platform)}
          <span style="color:${EMAIL_BRAND.ink};font-weight:500;">${platformLabel(a.platform)}</span>
          <span style="color:${EMAIL_BRAND.body};">${esc(formatHandle(a.username))}</span>
        </span>
      </td></tr>`,
    )
    .join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:8px 0 20px;">${rows}</table>`;
}

function renderWarmupReminderHtml(
  scheduledPostId: string,
  campaignName: string,
  accounts: ReminderAccount[],
  options: PostEmailOptions,
): { subject: string; html: string } {
  const url = `${appUrl()}/posts/${scheduledPostId}`;
  const subject = "Warm up your accounts: your post goes live in ~5 min";
  return {
    subject,
    html: emailShell(
      `${emailEyebrow()}
       ${emailHeading("Time to warm up your accounts")}
       <p style="color:${EMAIL_BRAND.body};margin:0 0 16px;line-height:1.55;font-size:15px;">${greeting(options.firstName ?? null)} your scheduled post for <strong style="color:${EMAIL_BRAND.ink};">${esc(campaignName)}</strong> goes live in about 5 minutes. Open these accounts now and scroll / like a few posts for a minute or two so your post lands naturally:</p>
       ${renderWarmupAccountsList(accounts)}
       ${emailButton(esc(url), "Open RippleUGC")}
       ${reminderFooter()}`,
      560,
    ),
  };
}

/**
 * Email the post owner ~5 min before go-live, listing the accounts the post
 * will publish to so they can warm them up. Writes to the EmailOutbox
 * (idempotent on messageKey `warmup-reminder:<postId>` — at most one per post).
 */
export async function sendWarmupReminderEmail(
  to: string,
  scheduledPostId: string,
  campaignName: string,
  accounts: ReminderAccount[],
  options: PostEmailOptions = {},
): Promise<void> {
  if (accounts.length === 0) return;
  if (await isSuppressed(to)) return;
  const { subject, html } = renderWarmupReminderHtml(
    scheduledPostId,
    campaignName,
    accounts,
    options,
  );
  const messageKey = `warmup-reminder:${scheduledPostId}`;
  await enqueueEmail({ messageKey, to, subject, html });
}

function renderFailureHtml(
  scheduledPostId: string,
  targets: TargetSummary[],
  options: PostEmailOptions,
): { subject: string; html: string } {
  const url = `${appUrl()}/posts/${scheduledPostId}`;
  const notLive = targets.filter((t) => t.status !== "PUBLISHED").length;
  const subject =
    targets.length === 0
      ? "Heads up: your scheduled post had an issue"
      : `Heads up: your post had an issue on ${notLive} ${notLive === 1 ? "platform" : "platforms"}`;

  const intro =
    targets.length === 0
      ? "One or more targets in your scheduled post didn't publish successfully. Open the post in RippleUGC for the detailed logs."
      : `${notLive} of ${targets.length} target${targets.length === 1 ? "" : "s"} in your scheduled post didn't publish successfully. The breakdown is below.`;

  // Per-target one-click retry: pass the scheduledPostId so each FAILED row
  // gets a token-signed "Retry this post" pill (re-publishes that one target,
  // no login). Harmless for the TikTok-cap case — the endpoint still surfaces
  // the cap message on the result page.
  const hasRetryable = targets.some((t) => t.status === "FAILED" && t.targetId);

  return {
    subject,
    html: emailShell(
      `${emailEyebrow("RippleUGC", EMAIL_BRAND.danger)}
       ${emailHeading("Your post had an issue")}
       <p style="color:${EMAIL_BRAND.body};margin:0 0 16px;line-height:1.55;font-size:15px;">${greeting(options.firstName ?? null)} ${intro}${hasRetryable ? " You can re-publish a failed account in one click below, no need to log in." : ""}</p>
       ${renderTargetsTable(targets, scheduledPostId)}
       ${emailButton(esc(url), "View post details and logs")}
       <p style="color:${EMAIL_BRAND.faint};font-size:13px;margin-top:24px;">Post ID: <code style="color:${EMAIL_BRAND.body};font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${esc(scheduledPostId)}</code></p>
       ${emailFooter()}`,
      560,
    ),
  };
}

/**
 * Failure email for a scheduled post that finalised as FAILED or
 * PARTIALLY_PUBLISHED.
 *
 * Backwards-compat: the original 2-arg signature `sendFailureEmail(to, postId)`
 * still works — pass no `targets` and the breakdown table is omitted. New
 * callers should pass the full `TargetSummary[]` so the email shows which
 * target(s) went live and which didn't.
 *
 * Post-mortem #12: resolves on outbox enqueue, NOT on actual delivery.
 * The email-outbox worker drains every 60 s. Idempotency key:
 * `post-failure:<scheduledPostId>` so a publish-worker retry cannot
 * double-send.
 */
export async function sendFailureEmail(
  to: string,
  scheduledPostId: string,
  targets: TargetSummary[] = [],
  options: PostEmailOptions = {},
): Promise<void> {
  if (await isSuppressed(to)) return;
  const { subject, html } = renderFailureHtml(scheduledPostId, targets, options);
  const messageKey = `post-failure:${scheduledPostId}`;
  await enqueueEmail({ messageKey, to, subject, html, costOwnerUserId: options.userId });
}

// ─── Payment failed (synchronous — Stripe webhook hot path) ─────────────────

export async function sendPaymentFailedEmail(
  to: string,
  invoiceId?: string,
): Promise<void> {
  // Producer-side suppression for parity with every other sender
  // (sendTokenExpiryEmail, sendTrialBudgetEmail, sendPostSuccessEmail,
  // sendFailureEmail, sendWarmupReminderEmail). Skip enqueueing for a
  // bounced/complained recipient rather than relying solely on the outbox
  // drain's suppression check.
  if (await isSuppressed(to)) return;
  const settingsUrl = `${appUrl()}/settings`;
  // Route through the idempotent outbox (like every other notification) so a
  // Stripe webhook redelivery — or any retry — collapses to a SINGLE send via
  // the stable messageKey. Keyed by Stripe invoice id when available, else a
  // per-day bucket. Previously this sent via Resend directly with no key, so
  // once the webhook started propagating failures, retries could spam the user.
  const messageKey = `payment-failed:${
    invoiceId ?? `${normaliseEmail(to)}:${dayBucket()}`
  }`;
  await enqueueEmail({
    messageKey,
    to,
    subject: "⚠️ Your payment failed. Update your billing info",
    html: `
      <p>We were unable to process your latest payment for RippleUGC Pro.</p>
      <p>Please <a href="${settingsUrl}">update your billing information</a> to keep your Pro features active.</p>
      <p>If you need help, reply to this email.</p>
    `,
  });
}
