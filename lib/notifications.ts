import { Resend } from "resend";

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

interface ExpiringAccount {
  platform: string;
  username: string;
  daysUntilExpiry: number;
}

export async function sendTokenExpiryEmail(
  to: string,
  accounts: ExpiringAccount[]
): Promise<void> {
  const accountRows = accounts
    .map(
      (a) =>
        `<tr>
          <td style="padding:8px 12px;border-bottom:1px solid #27272a;">${a.platform}</td>
          <td style="padding:8px 12px;border-bottom:1px solid #27272a;">@${a.username}</td>
          <td style="padding:8px 12px;border-bottom:1px solid #27272a;color:${a.daysUntilExpiry <= 1 ? "#ef4444" : "#eab308"};">${a.daysUntilExpiry <= 0 ? "Expired" : `${a.daysUntilExpiry} day(s)`}</td>
        </tr>`
    )
    .join("");

  const url = `${process.env.NEXTAUTH_URL}/accounts`;

  await getResend().emails.send({
    from: fromAddress,
    to,
    subject: "⚠️ Your connected account(s) need attention",
    html: `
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
    `,
  });
}

export async function sendTrialExpiryEmail(
  to: string,
  daysLeft: number
): Promise<void> {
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

  await getResend().emails.send({
    from: fromAddress,
    to,
    subject,
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px;background:#09090b;color:#fff;border-radius:16px;">
        <h2 style="margin:0 0 8px;font-size:24px;">${headline}</h2>
        <p style="color:#a1a1aa;margin:0 0 24px;">${body}</p>
        <a href="${url}" style="display:inline-block;padding:12px 24px;background:#7c3aed;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">Upgrade to Pro</a>
        <p style="color:#52525b;font-size:13px;margin-top:24px;">You're receiving this because your RippleUGC trial is ending soon.</p>
      </div>
    `,
  });
}

export async function sendFailureEmail(
  to: string,
  scheduledPostId: string
): Promise<void> {
  const url = `${process.env.NEXTAUTH_URL}/posts/${scheduledPostId}`;

  await getResend().emails.send({
    from: fromAddress,
    to,
    subject: "⚠️ A scheduled post failed to publish",
    html: `
      <p>One or more targets in your scheduled post failed to publish.</p>
      <p><a href="${url}">View post details and logs</a></p>
      <p>Post ID: <code>${scheduledPostId}</code></p>
    `,
  });
}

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
