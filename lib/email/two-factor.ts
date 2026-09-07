/**
 * Email-code 2FA: the "your sign-in code" email.
 *
 * Sent on the request hot path of an unrecognized-device login (the user is
 * staring at the screen waiting for the code), so — like the verification and
 * password-reset emails — it sends DIRECTLY rather than going through the
 * outbox worker. Direct ≠ raw SDK: it goes through sendEmailNow (the same
 * Resend→SES provider chain as the outbox, with a bounded retry), which
 * THROWS on failure. The old implementation called the Resend SDK and ignored
 * its `{ data, error }` result — the SDK does not throw on API errors, so a
 * rate-limited send looked successful and the user never got a code.
 *
 * The code itself is idempotent (re-sending the same code is harmless), so
 * the direct path's small double-send risk is acceptable in exchange for
 * zero queue latency.
 *
 * Never log the code. The caller passes the raw 6-digit code; it is only ever
 * rendered into the email body here.
 */
import { twoFactorMessageKey } from "./two-factor-message-key";
import { sendEmailNow } from "@/lib/email/direct-send";
import {
  EMAIL_BRAND,
  emailShell,
  emailEyebrow,
  emailHeading,
  emailFootnote,
} from "@/lib/email/brand";

/**
 * The code email's content — shared by the hot-path direct send below AND
 * the outbox fallback in /api/auth/2fa/start (when the whole provider chain
 * is down, the outbox retries every 60s within the code's 10-minute TTL,
 * which beats hard-failing the login).
 */
export function buildTwoFactorCodeEmail(code: string): {
  subject: string;
  html: string;
} {
  return {
    subject: "Your RippleUGC sign-in code",
    html: buildHtml(code),
  };
}

/**
 * Send the 6-digit 2FA sign-in code. Throws (DirectEmailSendError) when the
 * whole provider chain failed, so the caller can fall back to the outbox.
 */
export async function sendTwoFactorCodeEmail(
  to: string,
  code: string,
  challengeId: string,
): Promise<void> {
  const { subject, html } = buildTwoFactorCodeEmail(code);
  await sendEmailNow({
    to,
    subject,
    html,
    // The random issued-challenge identity survives provider/outbox retries;
    // neither the code nor recipient appears in headers or outbox keys.
    messageKey: twoFactorMessageKey(to, challengeId),
  });
}

function buildHtml(code: string): string {
  return emailShell(
      `${emailEyebrow()}
       ${emailHeading("Confirm it's you")}
       <p style="color:${EMAIL_BRAND.body};margin:0 0 24px;line-height:1.55;font-size:15px;">We noticed a sign-in from a new device or location. Enter this code to continue. It expires in 10 minutes.</p>
       <div style="background:${EMAIL_BRAND.surface};border:1px solid ${EMAIL_BRAND.border};border-radius:12px;padding:24px;text-align:center;font-size:36px;font-weight:700;letter-spacing:12px;color:${EMAIL_BRAND.ink};">
         ${code}
       </div>
       ${emailFootnote("If this wasn't you, someone may have your password. Change it right away. You can safely ignore this email if you didn't try to sign in.")}`,
    480,
  );
}
