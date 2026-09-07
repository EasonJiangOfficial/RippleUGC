/**
 * Browser-side helpers for the email-code 2FA login flow.
 *
 * The login pages call these BEFORE NextAuth `signIn`:
 *   - `startTwoFactor`      → POST /api/auth/2fa/start
 *   - `verifyTwoFactorCode` → POST /api/auth/2fa/verify
 *
 * Each returns a small discriminated result the page maps to UI state. The
 * `rc_device` cookie is set by the server on these responses (same-origin,
 * httpOnly) so the page never touches it directly.
 *
 * NOTE: trusting a device WITHOUT an emailed code (post-registration and
 * post-password-reset auto sign-in) is NOT done from the client. It happens
 * server-side inside the verify-email and reset-password API handlers, which
 * already proved email ownership — see lib/auth/establish-device.ts. There is
 * deliberately no client helper / public endpoint that trusts a device on
 * email+password alone, so a stolen password can't skip the device/IP 2FA.
 */

export type StartResult =
  | { kind: "ok" }
  | { kind: "2fa_required"; emailHint: string; delayed: boolean }
  /**
   * `unverified` mirrors /2fa/start's 403 "Please verify your email before
   * signing in" branch. It is surfaced as a FLAG rather than inferred from the
   * copy, because it is the one login failure with a specific way out (resend
   * the code / finish verifying) and the form previously offered neither —
   * leaving a user whose verification mail was lost with no route back into
   * their own account.
   */
  | { kind: "error"; message: string; unverified?: boolean };

export type VerifyResult =
  | { kind: "ok" }
  | { kind: "error"; message: string };

const GENERIC_ERROR = "Something went wrong. Please try again.";

async function postJson(
  url: string,
  body: Record<string, unknown>,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    // Same-origin so the Set-Cookie (rc_device) sticks.
    credentials: "same-origin",
  });
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    // empty / non-JSON body — leave data = {}
  }
  return { status: res.status, data };
}

/** Step 1: verify password + device; recognized → ok, else a code is emailed. */
export async function startTwoFactor(
  email: string,
  password: string,
): Promise<StartResult> {
  try {
    const { status, data } = await postJson("/api/auth/2fa/start", {
      email,
      password,
    });
    if (status === 200 && data.status === "ok") return { kind: "ok" };
    if (status === 200 && data.status === "2fa_required") {
      return {
        kind: "2fa_required",
        emailHint: typeof data.emailHint === "string" ? data.emailHint : "",
        // True when the server fell back to the queued send (provider chain
        // down) — the code arrives, just not instantly.
        delayed: data.delayed === true,
      };
    }
    return {
      kind: "error",
      message: typeof data.error === "string" ? data.error : GENERIC_ERROR,
      unverified: status === 403,
    };
  } catch {
    return { kind: "error", message: GENERIC_ERROR };
  }
}

/** Step 2: submit the emailed code; on ok the device is trusted + flagged. */
export async function verifyTwoFactorCode(
  email: string,
  password: string,
  code: string,
): Promise<VerifyResult> {
  try {
    const { status, data } = await postJson("/api/auth/2fa/verify", {
      email,
      password,
      code,
    });
    if (status === 200 && data.status === "ok") return { kind: "ok" };
    return {
      kind: "error",
      message: typeof data.error === "string" ? data.error : GENERIC_ERROR,
    };
  } catch {
    return { kind: "error", message: GENERIC_ERROR };
  }
}
