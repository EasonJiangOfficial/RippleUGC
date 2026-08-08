/**
 * Transactional emails for the UGC Portfolio Maker.
 *
 * Styled to match `lib/brand-invite-email.ts`. All sends are best-effort —
 * failures are logged, never thrown, so a flaky Resend call never breaks a
 * submission or a lifecycle sweep.
 */
import { Resend } from "resend";
import { resolveFromAddress } from "@/lib/email/providers";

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

const fromAddress = resolveFromAddress();

const ADMIN_EMAIL = process.env.CONTACT_EMAIL ?? "noreply@rippleugc.com";

// Brand accent — matches app --color-primary (#2563eb). Const name kept
// generic; was previously a purple that matched nothing in the product.
const ACCENT = "#2563eb";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Shared card shell so every email looks consistent. */
function shell(inner: string): string {
  return `
    <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:40px 24px;background:#ffffff;color:#09090b;border-radius:16px;border:1px solid #e4e4e7;">
      ${inner}
      <p style="color:#a1a1aa;font-size:12px;margin-top:32px;text-align:center;">RippleUGC · Portfolio Maker</p>
    </div>`;
}

/** Escape a URL for safe use inside an HTML attribute, allowing only http(s). */
function safeHref(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "#";
  } catch {
    return "#";
  }
  return escapeHtml(url);
}

function button(href: string, label: string): string {
  return `
    <div style="text-align:center;margin:32px 0;">
      <a href="${safeHref(href)}" style="display:inline-block;background:${ACCENT};color:#ffffff;padding:14px 28px;border-radius:10px;text-decoration:none;font-weight:600;font-size:16px;">${escapeHtml(label)}</a>
    </div>`;
}

async function send(to: string, subject: string, html: string): Promise<void> {
  try {
    await getResend().emails.send({ from: fromAddress, to, subject, html });
  } catch (err) {
    console.error("[portfolio/email] send failed:", err);
  }
}

// ─── Magic-link delivery ─────────────────────────────────────────────────────

/** Sent on submit (and on resend) — contains the status-page magic link. */
export async function sendMagicLinkEmail(params: {
  to: string;
  displayName: string;
  statusUrl: string;
}): Promise<void> {
  const html = shell(`
    <h1 style="font-size:24px;margin:0 0 12px;text-align:center;">Your portfolio is being built ✨</h1>
    <p style="color:#52525b;margin:0 0 8px;line-height:1.6;text-align:center;">
      Hi ${escapeHtml(params.displayName)}, we're generating your bespoke UGC
      portfolio right now. It usually takes a few minutes.
    </p>
    <p style="color:#52525b;margin:0 0 8px;line-height:1.6;text-align:center;">
      Use the secure link below to track progress, preview your site, and keep
      it live. <strong>Bookmark it</strong>. It's how you manage your portfolio
      (no password needed).
    </p>
    ${button(params.statusUrl, "View my portfolio status")}
    <p style="color:#a1a1aa;font-size:12px;text-align:center;">
      This link is private to you and expires in 30 days.
    </p>
  `);
  await send(params.to, "Your RippleUGC portfolio is on the way", html);
}

// ─── Live notification ───────────────────────────────────────────────────────

/**
 * "Your portfolio is live." Carries NO price and NO deadline: the creator
 * portfolio is included free on every plan since 2026-08-08, so a new site is
 * permanent the moment it deploys.
 *
 * `trialEndsAt` was a REQUIRED param and the worker only sent this email when
 * the portfolio had one. That is why it must go: entitled owners are granted
 * permanently (no trial window is ever written), so keeping the dependency
 * would have silently stopped the live-notification email for every creator.
 */
export async function sendPortfolioLiveEmail(params: {
  to: string;
  displayName: string;
  liveUrl: string;
  statusUrl: string;
}): Promise<void> {
  const html = shell(`
    <h1 style="font-size:24px;margin:0 0 12px;text-align:center;">Your portfolio is live 🎉</h1>
    <p style="color:#52525b;margin:0 0 8px;line-height:1.6;text-align:center;">
      Hi ${escapeHtml(params.displayName)}, your portfolio is now online:
    </p>
    <p style="text-align:center;margin:0 0 8px;">
      <a href="${safeHref(params.liveUrl)}" style="color:${ACCENT};font-weight:600;">${escapeHtml(params.liveUrl)}</a>
    </p>
    <p style="color:#52525b;margin:0 0 8px;line-height:1.6;text-align:center;">
      It's <strong>included free</strong> with your plan and stays online
      permanently &mdash; there is nothing to pay.
    </p>
    ${button(params.statusUrl, "Manage my portfolio")}
  `);
  await send(params.to, "Your RippleUGC portfolio is live", html);
}

// ─── Trial reminder ──────────────────────────────────────────────────────────

/**
 * LEGACY-ONLY. Nothing schedules this any more: every portfolio is entitled, so
 * the worker's reminder sweep promotes a leftover LIVE_TRIAL row to permanent
 * instead of nagging it. Kept (with the money removed) so a row that somehow
 * reaches the sweep before promotion cannot be told to pay for something that
 * is free.
 */
export async function sendTrialReminderEmail(params: {
  to: string;
  displayName: string;
  statusUrl: string;
  hoursLeft: number;
}): Promise<void> {
  void params.hoursLeft;
  const html = shell(`
    <h1 style="font-size:24px;margin:0 0 12px;text-align:center;">Your portfolio is yours to keep</h1>
    <p style="color:#52525b;margin:0 0 8px;line-height:1.6;text-align:center;">
      Hi ${escapeHtml(params.displayName)}, good news &mdash; your portfolio is
      now <strong>included free</strong> with your plan. There is nothing to
      pay and nothing expiring; it simply stays online.
    </p>
    ${button(params.statusUrl, "Manage my portfolio")}
  `);
  await send(params.to, "Your RippleUGC portfolio is included free", html);
}

// ─── Taken down ──────────────────────────────────────────────────────────────

export async function sendTakenDownEmail(params: {
  to: string;
  displayName: string;
  statusUrl: string;
}): Promise<void> {
  const html = shell(`
    <h1 style="font-size:24px;margin:0 0 12px;text-align:center;">Your portfolio was taken down</h1>
    <p style="color:#52525b;margin:0 0 8px;line-height:1.6;text-align:center;">
      Hi ${escapeHtml(params.displayName)}, your portfolio is currently offline.
      Your data is kept for 30 days &mdash; restore it from the link below at
      <strong>no cost</strong>; portfolios are now included free with every
      plan.
    </p>
    ${button(params.statusUrl, "Restore my portfolio")}
  `);
  await send(params.to, "Your RippleUGC portfolio was taken down", html);
}

// ─── Failure notifications ───────────────────────────────────────────────────

/** Sent to the creator when generation fails. */
export async function sendGenerationFailedEmail(params: {
  to: string;
  displayName: string;
  statusUrl: string;
}): Promise<void> {
  const html = shell(`
    <h1 style="font-size:24px;margin:0 0 12px;text-align:center;">We hit a snag</h1>
    <p style="color:#52525b;margin:0 0 8px;line-height:1.6;text-align:center;">
      Hi ${escapeHtml(params.displayName)}, something went wrong while building
      your portfolio. Our team has been notified and will retry it shortly.
      You don't need to do anything.
    </p>
    ${button(params.statusUrl, "Check status")}
  `);
  await send(params.to, "There was an issue building your portfolio", html);
}

/** Sent to the admin inbox when generation fails. */
export async function sendAdminFailureAlert(params: {
  portfolioId: string;
  slug: string;
  error: string;
}): Promise<void> {
  const html = shell(`
    <h2 style="font-size:20px;margin:0 0 12px;">Portfolio generation failed</h2>
    <table style="width:100%;border-collapse:collapse;color:#3f3f46;font-size:14px;">
      <tr><td style="padding:6px 0;color:#a1a1aa;width:90px;">Portfolio</td><td>${escapeHtml(params.portfolioId)}</td></tr>
      <tr><td style="padding:6px 0;color:#a1a1aa;">Slug</td><td>${escapeHtml(params.slug)}</td></tr>
    </table>
    <pre style="margin-top:16px;padding:14px;background:#f4f4f5;border:1px solid #e4e4e7;border-radius:10px;font-size:12px;white-space:pre-wrap;overflow-x:auto;">${escapeHtml(params.error.slice(0, 4000))}</pre>
  `);
  await send(ADMIN_EMAIL, `[Portfolio] Generation failed: ${params.slug}`, html);
}
