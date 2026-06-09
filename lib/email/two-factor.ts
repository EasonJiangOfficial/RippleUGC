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
import { sendEmailNow } from "@/lib/email/direct-send";
import {
  EMAIL_BRAND,
  emailShell,
  emailEyebrow,
  emailHeading,
  emailFootnote,
} from "@/lib/email/brand";

/**
 * Send the 6-digit 2FA sign-in code. Throws (DirectEmailSendError) when the
 * whole provider chain failed, so the caller can surface "couldn't send the
 * code, try again".
 */
export async function sendTwoFactorCodeEmail(
  to: string,
  code: string,
): Promise<void> {
  await sendEmailNow({
    to,
    subject: "Your RippleUGC sign-in code",
    html: emailShell(
      `${emailEyebrow()}
       ${emailHeading("Confirm it's you")}
       <p style="color:${EMAIL_BRAND.body};margin:0 0 24px;line-height:1.55;font-size:15px;">We noticed a sign-in from a new device or location. Enter this code to continue. It expires in 10 minutes.</p>
       <div style="background:${EMAIL_BRAND.surface};border:1px solid ${EMAIL_BRAND.border};border-radius:12px;padding:24px;text-align:center;font-size:36px;font-weight:700;letter-spacing:12px;color:${EMAIL_BRAND.ink};">
         ${code}
       </div>
       ${emailFootnote("If this wasn't you, someone may have your password — change it right away. You can safely ignore this email if you didn't try to sign in.")}`,
      480,
    ),
    // Stable per code → a hot-path retry of the SAME code is dedupable by
    // providers that honor idempotency keys; a NEW code is a new message.
    messageKey: `2fa-code-${to}-${code}`,
  });
}
