/**
 * Team ("coaching account") emails — sent when a brand or community adds a
 * member to their TEAM (the staff surface, NOT the creator roster).
 *
 * Two variants:
 *
 *  - `sendTeamCredentialsEmail` — the invited email had NO RippleUGC account,
 *    so the invite flow auto-provisioned one with a random password. This email
 *    is the ONLY place that plaintext password ever appears (it is never
 *    logged, stored, or returned by any API). Receiving it doubles as email
 *    verification — the account is created `emailVerified: true`.
 *
 *  - `sendTeamAddedEmail` — the invited email already had an account (e.g. an
 *    existing creator). Their password/plan are untouched; this is a light
 *    "you've been added" notification with a sign-in link.
 *
 * Both send through `sendEmailNow` (Resend → SES hot-path chain) and THROW on
 * failure — unlike lib/brand-invite-email.ts, which swallows. Callers
 * (lib/team/provision.ts) catch the throw and surface `emailDelivered: false`
 * to the inviting UI WITHOUT rolling back the account/membership: the account
 * is still reachable via the forgot-password flow, so the failure is
 * recoverable and the inviter must be told the truth about it.
 */
import { sendEmailNow } from "@/lib/email/direct-send";
import { emailUnsubscribeBlock } from "@/lib/email/brand";

/** Org flavor — drives copy only ("brand team" vs "community team"). */
export type TeamOrgKind = "BRAND" | "COMMUNITY";

export interface TeamCredentialsEmailParams {
  /** Recipient (the freshly provisioned account's email, canonicalised). */
  to: string;
  /** Org (brand/community) User id — used in the idempotency messageKey. */
  orgId: string;
  /** Display name of the brand/community for the subject + body. */
  orgName: string;
  orgKind: TeamOrgKind;
  /** The generated plaintext password. Rendered into the email body ONLY. */
  password: string;
}

export interface TeamAddedEmailParams {
  to: string;
  orgId: string;
  orgName: string;
  orgKind: TeamOrgKind;
}

/** Escape a value for safe interpolation into the HTML body. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** App origin for links — mirrors lib/brand-invite-email.ts. */
function baseUrl(): string {
  return process.env.NEXTAUTH_URL ?? "https://rippleugc.com";
}

function orgLabel(kind: TeamOrgKind): string {
  return kind === "COMMUNITY" ? "community" : "brand";
}

/** Shared subject — both variants announce the same event. */
function teamSubject(orgName: string): string {
  return `You've been added to ${orgName}'s team on RippleUGC`;
}

/** Shared outer card wrapper so both variants render consistently. */
function wrapCard(inner: string): string {
  return `
    <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:40px 24px;background:#ffffff;color:#09090b;border-radius:16px;border:1px solid #e4e4e7;">
      ${inner}
      <p style="color:#a1a1aa;font-size:12px;margin-top:32px;text-align:center;">If you weren't expecting this, you can ignore this email or contact the person who added you.</p>
      ${emailUnsubscribeBlock()}
    </div>
  `;
}

/**
 * Credentials email for a freshly auto-provisioned coaching account.
 *
 * Contains the login email, the generated password, a sign-in link, and a
 * line advising the recipient to set their own password via the
 * forgot-password flow (the app has no in-settings password change UI).
 *
 * Throws (propagates `DirectEmailSendError`) when the provider chain is
 * exhausted — the caller surfaces the failure to the inviter.
 */
export async function sendTeamCredentialsEmail(
  params: TeamCredentialsEmailParams,
): Promise<void> {
  const orgName = escapeHtml(params.orgName);
  const email = escapeHtml(params.to);
  // The password charset includes symbols — escape it like any untrusted
  // value so characters such as `<` or `&` can't break the markup.
  const password = escapeHtml(params.password);
  const label = orgLabel(params.orgKind);
  const loginUrl = `${baseUrl()}/login`;
  const forgotUrl = `${baseUrl()}/forgot-password`;

  const html = wrapCard(`
      <h1 style="font-size:24px;color:#09090b;margin:0 0 12px;line-height:1.3;text-align:center;">You're on <span style="color:#2563eb;font-style:italic;">${orgName}</span>'s team</h1>
      <p style="color:#52525b;margin:0 0 24px;line-height:1.6;text-align:center;">${orgName} added you to their ${label} team on RippleUGC. We created an account for you. Here are your login details:</p>
      <div style="background:#f4f4f5;border:1px solid #e4e4e7;border-radius:10px;padding:16px 20px;margin:0 0 24px;">
        <p style="margin:0 0 8px;color:#52525b;font-size:13px;">Email</p>
        <p style="margin:0 0 16px;color:#09090b;font-size:15px;font-weight:600;">${email}</p>
        <p style="margin:0 0 8px;color:#52525b;font-size:13px;">Temporary password</p>
        <p style="margin:0;color:#09090b;font-size:16px;font-weight:700;font-family:Menlo,Consolas,monospace;letter-spacing:1px;">${password}</p>
      </div>
      <div style="text-align:center;margin:32px 0;">
        <a href="${loginUrl}" style="display:inline-block;background:#2563eb;color:#ffffff;padding:14px 28px;border-radius:10px;text-decoration:none;font-weight:600;font-size:16px;">Sign in to RippleUGC</a>
      </div>
      <p style="color:#52525b;font-size:14px;margin:24px 0 0;line-height:1.6;">For security, set your own password after your first sign-in: use the <a href="${forgotUrl}" style="color:#2563eb;">forgot password</a> flow with this email address.</p>
  `);

  // Idempotency key — a retried/duplicated invite for the same org+email can
  // never double-send through a provider that honours idempotency keys.
  await sendEmailNow({
    to: params.to,
    subject: teamSubject(params.orgName),
    html,
    messageKey: `team-credentials-${params.orgId}-${params.to}`,
  });
}

/**
 * Light notification for an EXISTING account that was added to a team —
 * no credentials (their password is untouched), just a sign-in pointer.
 *
 * Throws on provider-chain exhaustion, same contract as the credentials
 * variant, so callers surface delivery failures uniformly.
 */
export async function sendTeamAddedEmail(
  params: TeamAddedEmailParams,
): Promise<void> {
  const orgName = escapeHtml(params.orgName);
  const label = orgLabel(params.orgKind);
  const loginUrl = `${baseUrl()}/login`;

  const html = wrapCard(`
      <h1 style="font-size:24px;color:#09090b;margin:0 0 12px;line-height:1.3;text-align:center;">You're on <span style="color:#2563eb;font-style:italic;">${orgName}</span>'s team</h1>
      <p style="color:#52525b;margin:0 0 24px;line-height:1.6;text-align:center;">${orgName} added you to their ${label} team on RippleUGC. Sign in with your existing account to access the ${label} workspace.</p>
      <div style="text-align:center;margin:32px 0;">
        <a href="${loginUrl}" style="display:inline-block;background:#2563eb;color:#ffffff;padding:14px 28px;border-radius:10px;text-decoration:none;font-weight:600;font-size:16px;">Sign in to RippleUGC</a>
      </div>
  `);

  await sendEmailNow({
    to: params.to,
    subject: teamSubject(params.orgName),
    html,
    messageKey: `team-added-${params.orgId}-${params.to}`,
  });
}
