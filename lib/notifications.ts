/**
 * User-facing email senders.
 *
 * Post-mortem #12 (codex revision): the user-facing senders below
 * (`sendFailureEmail`, `sendPostSuccessEmail`, `sendTokenExpiryEmail`,
 * `sendTrialExpiryEmail`) write to the EmailOutbox table — they do
 * NOT call Resend / SES directly. A separate worker (`worker/email-outbox.ts`)
 * drains the outbox via the codex-revised provider chain. Each sender
 * computes a deterministic `messageKey` so a retry from the caller
 * (queue retry, manual re-trigger, etc.) is collapsed by the outbox's
 * unique-key dedup — no double-send.
 *
 * The verification + password-reset + payment-failed senders still call
 * Resend directly. Reason: they're called on the request hot path of
 * sign-up / password reset, where a 60-second delay is unacceptable —
 * the user is staring at the screen waiting for the code. Those flows
 * accept double-send risk (the code itself idempotent — re-sending the
 * same code does no harm) in exchange for the latency.
 */
import { Resend } from "resend";
import { prisma } from "@/lib/prisma";
import { enqueueEmail, normaliseEmail } from "@/lib/email/outbox";

let _resend: Resend | null = null;
function getResend(): Resend {
  if (!_resend) {
    if (!process.env.RESEND_API_KEY) {
      throw new Error("RESEND_API_KEY environment variable is not set");
    }
    _resend = new Resend(process.env.RESEND_API_KEY);
  }
  return _resend;
}

const fromAddress =
  process.env.RESEND_FROM ?? "RippleUGC <noreply@rippleugc.com>";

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

export async function sendVerificationEmail(to: string, code: string): Promise<void> {
  await getResend().emails.send({
    from: fromAddress,
    to,
    subject: "Your RippleUGC verification code",
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px;background:#09090b;color:#fff;border-radius:16px;">
        <h2 style="margin:0 0 8px;font-size:24px;">Verify your email</h2>
        <p style="color:#a1a1aa;margin:0 0 24px;">Enter this code to complete your sign up. It expires in 15 minutes.</p>
        <div style="background:#18181b;border:1px solid #3f3f46;border-radius:12px;padding:24px;text-align:center;font-size:36px;font-weight:700;letter-spacing:12px;color:#fff;">
          ${code}
        </div>
        <p style="color:#52525b;font-size:13px;margin-top:24px;">If you didn't create an account, you can ignore this email.</p>
      </div>
    `,
  });
}

export async function sendPasswordResetEmail(to: string, code: string): Promise<void> {
  await getResend().emails.send({
    from: fromAddress,
    to,
    subject: "Reset your RippleUGC password",
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px;background:#09090b;color:#fff;border-radius:16px;">
        <h2 style="margin:0 0 8px;font-size:24px;">Reset your password</h2>
        <p style="color:#a1a1aa;margin:0 0 24px;">Enter this code to set a new password. It expires in 15 minutes.</p>
        <div style="background:#18181b;border:1px solid #3f3f46;border-radius:12px;padding:24px;text-align:center;font-size:36px;font-weight:700;letter-spacing:12px;color:#fff;">
          ${code}
        </div>
        <p style="color:#52525b;font-size:13px;margin-top:24px;">If you didn't request a password reset, you can ignore this email.</p>
      </div>
    `,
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
          <td style="padding:8px 12px;border-bottom:1px solid #27272a;">${a.platform}</td>
          <td style="padding:8px 12px;border-bottom:1px solid #27272a;">@${a.username}</td>
          <td style="padding:8px 12px;border-bottom:1px solid #27272a;color:${a.daysUntilExpiry <= 1 ? "#ef4444" : "#eab308"};">${a.daysUntilExpiry <= 0 ? "Expired" : `${a.daysUntilExpiry} day(s)`}</td>
        </tr>`,
    )
    .join("");

  const url = `${process.env.NEXTAUTH_URL}/accounts`;

  return `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:32px;background:#09090b;color:#fff;border-radius:16px;">
        <h2 style="margin:0 0 8px;font-size:24px;">Account Token Expiring</h2>
        <p style="color:#a1a1aa;margin:0 0 24px;">The following connected account(s) have tokens that are expiring soon or have already expired. Reconnect them to keep posting.</p>
        <table style="width:100%;border-collapse:collapse;background:#18181b;border-radius:8px;overflow:hidden;font-size:14px;">
          <thead>
            <tr style="background:#27272a;">
              <th style="padding:8px 12px;text-align:left;">Platform</th>
              <th style="padding:8px 12px;text-align:left;">Account</th>
              <th style="padding:8px 12px;text-align:left;">Expires In</th>
            </tr>
          </thead>
          <tbody>${accountRows}</tbody>
        </table>
        <a href="${url}" style="display:inline-block;margin-top:24px;padding:12px 24px;background:#7c3aed;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">Reconnect Accounts</a>
        <p style="color:#52525b;font-size:13px;margin-top:24px;">You're receiving this because one or more of your linked social accounts need to be re-authenticated.</p>
      </div>
    `;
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

// ─── Trial expiry (outbox) ──────────────────────────────────────────────────

function renderTrialExpiryHtml(daysLeft: number): {
  subject: string;
  html: string;
} {
  const url = `${process.env.NEXTAUTH_URL}/pricing`;

  const isExpired = daysLeft <= 0;
  const subject = isExpired
    ? "Your RippleUGC free trial has ended"
    : `Your RippleUGC free trial expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`;

  const headline = isExpired
    ? "Your free trial has ended"
    : `Your free trial expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`;

  const body = isExpired
    ? "Your 7-day free trial has ended. Upgrade to Pro to keep scheduling and publishing posts."
    : "Your free trial is ending soon. Upgrade to Pro to keep full access to scheduling, campaigns, and publishing.";

  return {
    subject,
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px;background:#09090b;color:#fff;border-radius:16px;">
        <h2 style="margin:0 0 8px;font-size:24px;">${headline}</h2>
        <p style="color:#a1a1aa;margin:0 0 24px;">${body}</p>
        <a href="${url}" style="display:inline-block;padding:12px 24px;background:#7c3aed;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">Upgrade to Pro</a>
        <p style="color:#52525b;font-size:13px;margin-top:24px;">You're receiving this because your RippleUGC trial is ending soon.</p>
      </div>
    `,
  };
}

/**
 * Enqueue the trial-expiry email. Resolves on outbox enqueue, NOT on
 * actual delivery — the email-outbox worker drains every 60 s.
 *
 * Idempotency: `trial-expiry:<lowercased-email>:<YYYY-MM-DD>` so a
 * second cron tick within the same day collapses.
 */
export async function sendTrialExpiryEmail(
  to: string,
  daysLeft: number,
): Promise<void> {
  if (await isSuppressed(to)) return;
  const { subject, html } = renderTrialExpiryHtml(daysLeft);
  const messageKey = `trial-expiry:${normaliseEmail(to)}:${dayBucket()}`;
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
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  username: string;
  status: "PUBLISHED" | "FAILED" | "CANCELLED" | "PUBLISHING";
  platformPostId: string | null;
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
      return { glyph: "✅", label: "live", color: "#22c55e" };
    case "FAILED":
      return { glyph: "❌", label: "failed", color: "#ef4444" };
    case "CANCELLED":
      return { glyph: "⚠", label: "cancelled", color: "#eab308" };
    case "PUBLISHING":
      return { glyph: "⏳", label: "still publishing", color: "#a1a1aa" };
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

function renderTargetRow(t: TargetSummary): string {
  const link = buildPostDeepLink(t);
  const status = statusVisual(t.status);
  const usernameCell = link
    ? `<a href="${esc(link)}" style="color:#7c3aed;text-decoration:none;">@${esc(t.username)}</a>`
    : `<span>@${esc(t.username)}</span>`;
  return `
    <tr>
      <td style="padding:10px 12px;border-bottom:1px solid #27272a;color:#fff;">
        <span style="display:inline-flex;align-items:center;gap:6px;color:#a1a1aa;">${platformGlyph(t.platform)}<span style="color:#fff;font-weight:500;">${platformLabel(t.platform)}</span></span>
      </td>
      <td style="padding:10px 12px;border-bottom:1px solid #27272a;color:#fff;">${usernameCell}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #27272a;color:${status.color};white-space:nowrap;">
        <span style="font-weight:600;">${status.glyph} ${status.label}</span>
      </td>
    </tr>
  `.trim();
}

function renderTargetsTable(targets: TargetSummary[]): string {
  if (targets.length === 0) return "";
  return `
    <table style="width:100%;border-collapse:collapse;background:#18181b;border:1px solid #27272a;border-radius:8px;overflow:hidden;font-size:14px;margin-top:8px;">
      <thead>
        <tr style="background:#27272a;color:#a1a1aa;">
          <th style="padding:8px 12px;text-align:left;font-weight:500;">Platform</th>
          <th style="padding:8px 12px;text-align:left;font-weight:500;">Account</th>
          <th style="padding:8px 12px;text-align:left;font-weight:500;">Status</th>
        </tr>
      </thead>
      <tbody>${targets.map(renderTargetRow).join("")}</tbody>
    </table>
  `;
}

function greeting(firstName: string | null): string {
  return firstName ? `Hi ${esc(firstName)},` : "Hi,";
}

function emailFooter(): string {
  const settingsUrl = `${process.env.NEXTAUTH_URL ?? ""}/settings`;
  return `
    <p style="color:#52525b;font-size:12px;margin-top:24px;line-height:1.5;">
      You're receiving this because you have post-publish emails enabled.
      <a href="${esc(settingsUrl)}" style="color:#a1a1aa;text-decoration:underline;">Manage email preferences</a>.
    </p>
  `;
}

interface PostEmailOptions {
  firstName?: string | null;
}

function renderPostSuccessHtml(
  scheduledPostId: string,
  targets: TargetSummary[],
  options: PostEmailOptions,
): { subject: string; html: string } {
  const url = `${process.env.NEXTAUTH_URL ?? ""}/posts/${scheduledPostId}`;
  const publishedCount = targets.filter((t) => t.status === "PUBLISHED").length;
  const platformNoun = publishedCount === 1 ? "platform" : "platforms";
  const subject = `Your post is live on ${publishedCount} ${platformNoun}`;
  return {
    subject,
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:32px;background:#09090b;color:#fff;border-radius:16px;">
        <p style="margin:0 0 4px;color:#7c3aed;font-size:13px;font-weight:600;letter-spacing:1px;text-transform:uppercase;">RippleUGC</p>
        <h2 style="margin:0 0 8px;font-size:22px;">Your post is live</h2>
        <p style="color:#a1a1aa;margin:0 0 16px;line-height:1.5;">${greeting(options.firstName ?? null)} your scheduled post just went live on ${publishedCount} ${platformNoun}. Tap an account to open the live post.</p>
        ${renderTargetsTable(targets)}
        <a href="${esc(url)}" style="display:inline-block;margin-top:24px;padding:12px 24px;background:#7c3aed;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">View post in RippleUGC</a>
        ${emailFooter()}
      </div>
    `,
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
  await enqueueEmail({ messageKey, to, subject, html });
}

function renderFailureHtml(
  scheduledPostId: string,
  targets: TargetSummary[],
  options: PostEmailOptions,
): { subject: string; html: string } {
  const url = `${process.env.NEXTAUTH_URL ?? ""}/posts/${scheduledPostId}`;
  const notLive = targets.filter((t) => t.status !== "PUBLISHED").length;
  const subject =
    targets.length === 0
      ? "Heads up — your scheduled post had an issue"
      : `Heads up — your post had an issue on ${notLive} ${notLive === 1 ? "platform" : "platforms"}`;

  const intro =
    targets.length === 0
      ? "One or more targets in your scheduled post didn't publish successfully. Open the post in RippleUGC for the detailed logs."
      : `${notLive} of ${targets.length} target${targets.length === 1 ? "" : "s"} in your scheduled post didn't publish successfully. The breakdown is below.`;

  return {
    subject,
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:32px;background:#09090b;color:#fff;border-radius:16px;">
        <p style="margin:0 0 4px;color:#ef4444;font-size:13px;font-weight:600;letter-spacing:1px;text-transform:uppercase;">RippleUGC</p>
        <h2 style="margin:0 0 8px;font-size:22px;">Your post had an issue</h2>
        <p style="color:#a1a1aa;margin:0 0 16px;line-height:1.5;">${greeting(options.firstName ?? null)} ${intro}</p>
        ${renderTargetsTable(targets)}
        <a href="${esc(url)}" style="display:inline-block;margin-top:24px;padding:12px 24px;background:#7c3aed;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">View post details and logs</a>
        <p style="color:#52525b;font-size:13px;margin-top:24px;">Post ID: <code style="color:#a1a1aa;">${esc(scheduledPostId)}</code></p>
        ${emailFooter()}
      </div>
    `,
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
  await enqueueEmail({ messageKey, to, subject, html });
}

// ─── Payment failed (synchronous — Stripe webhook hot path) ─────────────────

export async function sendPaymentFailedEmail(to: string): Promise<void> {
  const settingsUrl = `${process.env.NEXTAUTH_URL}/settings`;

  await getResend().emails.send({
    from: fromAddress,
    to,
    subject: "⚠️ Your payment failed — update your billing info",
    html: `
      <p>We were unable to process your latest payment for RippleUGC Pro.</p>
      <p>Please <a href="${settingsUrl}">update your billing information</a> to keep your Pro features active.</p>
      <p>If you need help, reply to this email.</p>
    `,
  });
}
