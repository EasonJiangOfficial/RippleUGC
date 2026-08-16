/**
 * Tests for lib/auth/client.ts — the browser-side 2FA fetch helpers.
 *
 * Stubs global.fetch to assert request shape and response mapping:
 *  - start: ok / 2fa_required / error (with server message + generic fallback)
 *  - verify: ok / error
 *  - network throw → generic error (never crashes the login page)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { startTwoFactor, verifyTwoFactorCode } from "@/lib/auth/client";

function jsonResponse(status: number, body: unknown) {
  return {
    status,
    json: async () => body,
  } as unknown as Response;
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
});

describe("startTwoFactor", () => {
  it("posts email+password to /api/auth/2fa/start as same-origin JSON", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { status: "ok" }));
    await startTwoFactor("a@b.com", "pw");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/auth/2fa/start");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect(JSON.parse(init.body)).toEqual({ email: "a@b.com", password: "pw" });
  });

  it("maps status:ok → { kind: 'ok' }", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { status: "ok" }));
    expect(await startTwoFactor("a@b.com", "pw")).toEqual({ kind: "ok" });
  });

  it("maps status:2fa_required → { kind: '2fa_required', emailHint }", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { status: "2fa_required", emailHint: "a•••@b.com" }),
    );
    expect(await startTwoFactor("a@b.com", "pw")).toEqual({
      kind: "2fa_required",
      emailHint: "a•••@b.com",
      delayed: false,
    });
  });

  it("maps an error response to { kind: 'error' } with the server message", async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { error: "Invalid email or password" }));
    expect(await startTwoFactor("a@b.com", "pw")).toEqual({
      kind: "error",
      message: "Invalid email or password",
      // A 401 is a bad credential, NOT an unverified email — the login form
      // must not offer "resend your verification code" for a wrong password.
      unverified: false,
    });
  });

  it("flags the 403 unverified-email refusal, so login can offer a way out", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(403, { error: "Please verify your email before signing in." }),
    );
    expect(await startTwoFactor("a@b.com", "pw")).toEqual({
      kind: "error",
      message: "Please verify your email before signing in.",
      unverified: true,
    });
  });

  it("uses a generic message when the server gives none", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, {}));
    const r = await startTwoFactor("a@b.com", "pw");
    expect(r.kind).toBe("error");
  });

  it("maps a network throw to a generic error (never throws)", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    const r = await startTwoFactor("a@b.com", "pw");
    expect(r.kind).toBe("error");
  });
});

describe("verifyTwoFactorCode", () => {
  it("posts email+password+code to /api/auth/2fa/verify", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { status: "ok" }));
    await verifyTwoFactorCode("a@b.com", "pw", "123456");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/auth/2fa/verify");
    expect(JSON.parse(init.body)).toEqual({
      email: "a@b.com",
      password: "pw",
      code: "123456",
    });
  });

  it("maps status:ok → { kind: 'ok' }", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { status: "ok" }));
    expect(await verifyTwoFactorCode("a@b.com", "pw", "123456")).toEqual({ kind: "ok" });
  });

  it("maps a 400 wrong-code response to an error with the server message", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(400, { error: "That code is incorrect.", attemptsRemaining: 3 }),
    );
    expect(await verifyTwoFactorCode("a@b.com", "pw", "000000")).toEqual({
      kind: "error",
      message: "That code is incorrect.",
    });
  });
});

describe("no public password-only device-trust helper", () => {
  it("does NOT export an establishTrustedDevice client helper (2FA bypass removed)", async () => {
    // Regression for the HIGH-severity 2FA bypass: trusting a device on
    // email+password alone must NOT be reachable from the client. Trust is now
    // established only server-side inside the verify-email / reset-password
    // handlers, which prove email ownership. Importing the module must expose
    // no establishTrustedDevice symbol.
    const mod = (await import("@/lib/auth/client")) as Record<string, unknown>;
    expect(mod.establishTrustedDevice).toBeUndefined();
  });
});

describe("startTwoFactor · delayed-code flag (outbox fallback)", () => {
  it("carries delayed: true through when the server queued the code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(200, {
          status: "2fa_required",
          emailHint: "a•••@b.com",
          delayed: true,
        }),
      ),
    );
    expect(await startTwoFactor("a@b.com", "pw")).toEqual({
      kind: "2fa_required",
      emailHint: "a•••@b.com",
      delayed: true,
    });
  });
});
