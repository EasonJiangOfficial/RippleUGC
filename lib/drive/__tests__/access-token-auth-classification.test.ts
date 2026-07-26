/**
 * Regression coverage for the `invalid_client` Drive outage.
 *
 * A worker service deployed WITHOUT GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
 * sent the literal string "undefined" as the client_id on every Drive token
 * refresh. Google answered `invalid_client — The OAuth client was not found.`,
 * which reads like a deleted OAuth client in Google Cloud Console but was
 * purely an unset env var on that one service. Folders whose access token had
 * not yet expired kept importing, so the integration looked healthy while it
 * was rotting.
 *
 * Two invariants are pinned here:
 *   1. The credential preflight fires BEFORE any network call, so "undefined"
 *      is never sent to Google and the error names the real cause.
 *   2. Auth-class refusals are classified CONFIG (operator fixes it) vs GRANT
 *      (only that user can fix it), and everything else stays a plain Error so
 *      existing transient/fail-open handling is untouched.
 *
 * Mocks mirror the sibling access-token suites (ioredis / prisma / encrypt).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => {
  const redisMock = {
    set: vi.fn(async () => "OK"),
    get: vi.fn(async () => null),
    eval: vi.fn(async () => 1),
    on: vi.fn(),
  };
  return { redisMock };
});

vi.mock("ioredis", () => ({
  __esModule: true,
  default: class {
    constructor() {
      return h.redisMock as unknown as object;
    }
  },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    driveWatchFolder: { findUnique: vi.fn(), updateMany: vi.fn() },
  },
}));
vi.mock("@/lib/encrypt", () => ({
  encrypt: (x: string) => x,
  decrypt: (x: string) => x,
}));

import {
  refreshDriveTokenFromGoogle,
  isDriveTokenAuthError,
  describeDriveTokenAuthFailure,
  DriveTokenAuthError,
  missingDriveOAuthEnvVars,
} from "@/lib/drive/access-token";

/** Google's error-shaped refusal body. */
function mockGoogleError(error: string, description = "") {
  global.fetch = vi.fn(async () => ({
    ok: false,
    status: 400,
    json: async () => ({ error, error_description: description }),
  })) as unknown as typeof fetch;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("GOOGLE_CLIENT_ID", "test-client-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-client-secret");
  global.fetch = vi.fn(async () => ({
    ok: true,
    json: async () => ({ access_token: "new-token", expires_in: 3600 }),
  })) as unknown as typeof fetch;
});

describe("credential preflight (the outage's root cause)", () => {
  // This is the ACTUAL production shape of the outage: the Railway service
  // never had the variable at all (`process.env.GOOGLE_CLIENT_ID` is
  // `undefined`, not `""`). `vi.stubEnv(name, "")` below is a DIFFERENT,
  // also-real failure mode (a variable that exists but was cleared) — both
  // need their own case because `?.trim()` must reject both, and a fix that
  // only special-cased `""` would still let a truly-absent var slip through
  // if it were ever guarded with `?? ""` instead of `?.trim()`.
  it("throws a CONFIG auth error WITHOUT calling Google when client id is truly absent from the environment (not merely empty)", async () => {
    // vi.stubEnv only accepts strings, so simulate real absence with `delete`
    // directly and restore it in this test so later tests' beforeEach isn't
    // affected by a stub vi.unstubAllEnvs() wouldn't know how to undo.
    const original = process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_ID;
    try {
      expect(process.env.GOOGLE_CLIENT_ID).toBeUndefined();

      const err = await refreshDriveTokenFromGoogle("renc").catch((e) => e);

      expect(isDriveTokenAuthError(err)).toBe(true);
      expect((err as DriveTokenAuthError).kind).toBe("CONFIG");
      expect((err as DriveTokenAuthError).googleError).toBe(
        "missing_client_credentials",
      );
      // The whole point: we never put the string "undefined" on the wire —
      // fetch must not be called at all, so there is no request body for the
      // literal string "undefined" to appear in.
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      if (original === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = original;
    }
  });

  it("throws a CONFIG auth error WITHOUT calling Google when client id is set to the empty string", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "");

    const err = await refreshDriveTokenFromGoogle("renc").catch((e) => e);

    expect(isDriveTokenAuthError(err)).toBe(true);
    expect((err as DriveTokenAuthError).kind).toBe("CONFIG");
    expect((err as DriveTokenAuthError).googleError).toBe(
      "missing_client_credentials",
    );
    // The whole point: we never put the string "undefined" on the wire.
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("throws a CONFIG auth error when the client SECRET is unset", async () => {
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");

    const err = await refreshDriveTokenFromGoogle("renc").catch((e) => e);

    expect(isDriveTokenAuthError(err)).toBe(true);
    expect((err as DriveTokenAuthError).kind).toBe("CONFIG");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("treats a whitespace-only credential as absent", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "   ");

    const err = await refreshDriveTokenFromGoogle("renc").catch((e) => e);

    expect(isDriveTokenAuthError(err)).toBe(true);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("names the env vars and says no user action is required", () => {
    const err = new DriveTokenAuthError(
      "CONFIG",
      "missing_client_credentials",
      "boom",
    );
    const text = describeDriveTokenAuthFailure(err);

    expect(text).toContain("GOOGLE_CLIENT_ID");
    expect(text).toContain("GOOGLE_CLIENT_SECRET");
    expect(text).toMatch(/no user action/i);
  });

  it("sends the configured credentials when they ARE present (both-set happy path)", async () => {
    await refreshDriveTokenFromGoogle("renc");

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const body = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0][1].body as URLSearchParams;
    expect(body.get("client_id")).toBe("test-client-id");
    expect(body.get("client_secret")).toBe("test-client-secret");
    expect(body.get("grant_type")).toBe("refresh_token");
    // Regression pin: the outage's literal signature was `client_id=undefined`
    // — assert the serialized body can never contain that string, on the one
    // code path that actually reaches `fetch`.
    expect(body.toString()).not.toContain("undefined");
  });
});

describe("Google refusal classification", () => {
  it("classifies invalid_client as CONFIG — our client, not the user's grant", async () => {
    mockGoogleError("invalid_client", "The OAuth client was not found.");

    const err = await refreshDriveTokenFromGoogle("renc").catch((e) => e);

    expect(isDriveTokenAuthError(err)).toBe(true);
    expect((err as DriveTokenAuthError).kind).toBe("CONFIG");
    expect((err as DriveTokenAuthError).googleError).toBe("invalid_client");
    // Message keeps Google's own wording for log continuity.
    expect((err as Error).message).toContain("The OAuth client was not found.");
  });

  it("classifies unauthorized_client as CONFIG", async () => {
    mockGoogleError("unauthorized_client");

    const err = await refreshDriveTokenFromGoogle("renc").catch((e) => e);

    expect((err as DriveTokenAuthError).kind).toBe("CONFIG");
  });

  it("classifies invalid_grant as GRANT — only that user can fix it", async () => {
    mockGoogleError("invalid_grant", "Token has been expired or revoked.");

    const err = await refreshDriveTokenFromGoogle("renc").catch((e) => e);

    expect(isDriveTokenAuthError(err)).toBe(true);
    expect((err as DriveTokenAuthError).kind).toBe("GRANT");
    expect(describeDriveTokenAuthFailure(err as DriveTokenAuthError)).toMatch(
      /reconnect/i,
    );
  });

  it("does NOT describe a CONFIG fault as something the user must fix", () => {
    const err = new DriveTokenAuthError("CONFIG", "invalid_client", "boom");
    const text = describeDriveTokenAuthFailure(err);

    // A config fault mass-alerting as "reconnect Drive" would send every
    // creator through a re-consent that fixes nothing.
    expect(text).toMatch(/no user action/i);
    expect(text).not.toMatch(/reconnect/i);
  });

  it("leaves non-auth failures as plain transient Errors", async () => {
    mockGoogleError("internal_failure", "backend error");

    const err = await refreshDriveTokenFromGoogle("renc").catch((e) => e);

    expect(err).toBeInstanceOf(Error);
    expect(isDriveTokenAuthError(err)).toBe(false);
  });

  it("leaves a bodyless non-2xx as a plain transient Error", async () => {
    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => {
        throw new Error("not json");
      },
    })) as unknown as typeof fetch;

    const err = await refreshDriveTokenFromGoogle("renc").catch((e) => e);

    expect(err).toBeInstanceOf(Error);
    expect(isDriveTokenAuthError(err)).toBe(false);
  });
});

describe("missingDriveOAuthEnvVars (worker/index.ts startup check)", () => {
  it("returns [] when both vars are present (both-set happy path)", () => {
    expect(missingDriveOAuthEnvVars()).toEqual([]);
  });

  it("reports GOOGLE_CLIENT_ID when it is truly unset (deleted, not empty)", () => {
    const original = process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_ID;
    try {
      expect(missingDriveOAuthEnvVars()).toEqual(["GOOGLE_CLIENT_ID"]);
    } finally {
      if (original === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = original;
    }
  });

  it("reports GOOGLE_CLIENT_SECRET when it is set to the empty string", () => {
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
    expect(missingDriveOAuthEnvVars()).toEqual(["GOOGLE_CLIENT_SECRET"]);
  });

  it("reports both when both are whitespace-only", () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "   ");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "\t");
    expect(missingDriveOAuthEnvVars()).toEqual([
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
    ]);
  });
});
