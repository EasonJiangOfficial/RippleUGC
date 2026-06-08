/**
 * Email-code 2FA: the "your sign-in code" email.
 *
 * Sent on the request hot path of an unrecognized-device login (the user is
 * staring at the screen waiting for the code), so — like the verification and
 * password-reset emails — it calls Resend DIRECTLY rather than going through
 * the outbox worker. The code itself is idempotent (re-sending the same code is
 * harmless), so the small double-send risk of the direct path is acceptable in
 * exchange for zero queue latency.
 *
 * Never log the code. The caller passes the raw 6-digit code; it is only ever
 * rendered into the email body here.
 */
import { Resend } from "resend";
import {
  EMAIL_BRAND,
  emailShell,
  emailEyebrow,
  emailHeading,
  emailFootnote,
} from "@/lib/email/brand";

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

/**
 * Send the 6-digit 2FA sign-in code. Throws on a hard Resend failure so the
 * caller can decide whether to surface "couldn't send the code, try again".
 */
export async function sendTwoFactorCodeEmail(
  to: string,
  code: string,
): Promise<void> {
  await getResend().emails.send({
    from: fromAddress,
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
  });
}
