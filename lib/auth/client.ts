/**
 * Browser-side helpers for the email-code 2FA login flow.
 *
 * The login pages call these BEFORE NextAuth `signIn`:
 *   - `startTwoFactor`         → POST /api/auth/2fa/start
 *   - `verifyTwoFactorCode`    → POST /api/auth/2fa/verify
 *   - `establishTrustedDevice` → POST /api/auth/2fa/establish-device
 *
 * Each returns a small discriminated result the page maps to UI state. The
 * `rc_device` cookie is set by the server on these responses (same-origin,
 * httpOnly) so the page never touches it directly.
 *
 * `establishTrustedDevice` is used by the register and forgot-password pages,
 * where email ownership is ALREADY proven server-side (the verify-email code /
 * reset link), to grant this device the 2fa-passed state so the immediate
 * post-flow signIn succeeds WITHOUT a redundant emailed code — the login pages
 * still use start/verify (a real new login).
 */

export type StartResult =
  | { kind: "ok" }
  | { kind: "2fa_required"; emailHint: string }
  | { kind: "error"; message: string };

export type VerifyResult =
  | { kind: "ok" }
  | { kind: "error"; message: string };

export type EstablishResult =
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
      };
    }
    return {
      kind: "error",
      message: typeof data.error === "string" ? data.error : GENERIC_ERROR,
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

/**
 * Establish the device-passed state (trust this device + set the 2fa-passed
 * flag) WITHOUT a code, for flows where email ownership is already proven —
 * register's email verification and forgot-password's reset. Call this right
 * before the auto signIn so the gate admits it. On error the caller can still
 * fall through to signIn (which will then require the full code flow), so the
 * worst case is a redundant code, never a lockout.
 */
export async function establishTrustedDevice(
  email: string,
  password: string,
): Promise<EstablishResult> {
  try {
    const { status, data } = await postJson("/api/auth/2fa/establish-device", {
      email,
      password,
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
