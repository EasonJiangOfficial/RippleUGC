/**
 * Regression coverage for the SOCIAL-ACCOUNT half of the `invalid_client`
 * outage — `lib/token-refresh.ts`.
 *
 * PR #1087/#1090 hardened `lib/drive/**` so a missing GOOGLE_CLIENT_ID /
 * GOOGLE_CLIENT_SECRET fails loudly instead of POSTing the literal string
 * `"undefined"` to Google. `refreshYouTubeToken` kept the EXACT same
 * non-null-asserted `process.env.GOOGLE_CLIENT_ID!` pattern and the exact same
 * Google token endpoint, with no preflight, no CONFIG/GRANT classification and
 * no alert — so a service missing those vars would POST
 * `client_id=undefined&client_secret=undefined` and rot silently. TikTok's
 * `process.env.TIKTOK_CLIENT_KEY!` was the same bug on the same file.
 *
 * Invariants pinned here:
 *   1. The credential preflight fires BEFORE any network call — for a var that
 *      is truly ABSENT, one that is EMPTY, and one that is WHITESPACE-only.
 *      Those are three distinct real-world states and `!x?.trim()` must reject
 *      all three.
 *   2. On the ONE path that does reach the provider (both credentials set),
 *      the serialized request body can never contain the literal "undefined".
 *   3. Auth-class refusals are classified CONFIG (an operator sets an env var;
 *      the user's grant is fine) vs GRANT (only that user can fix it), and
 *      everything else stays a plain Error so existing transient handling is
 *      untouched.
 *   4. A CONFIG failure raises a CRITICAL alert and does NOT email the user
 *      "reconnect your account" — the remediations are opposite, and the wrong
 *      one sends every affected creator through a re-consent that fixes
 *      nothing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ConnectedAccount, User } from "@prisma/client";

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return { ...actual, default: { post: vi.fn(), get: vi.fn() } };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { update: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/encrypt", () => ({
  encrypt: vi.fn((val: string) => `enc:${val}`),
  decrypt: vi.fn((val: string) => val.replace("enc:", "")),
}));

vi.mock("@/lib/notifications", () => ({
  sendTokenExpiryEmail: vi.fn().mockResolvedValue(undefined),
}));

// recordAlert reaches Redis (lib/alerts/throttle.ts) and Postgres; stub it so
// this stays a pure unit test and we can assert on the alert payload.
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn().mockResolvedValue(undefined),
    resolveAlert: vi.fn().mockResolvedValue(1),
  }),
);

import axios from "axios";
import { prisma } from "@/lib/prisma";
import { sendTokenExpiryEmail } from "@/lib/notifications";
import { recordAlert, resolveAlert } from "@/lib/alerts/record";
import {
  refreshYouTubeToken,
  refreshTikTokToken,
  refreshExpiringTokens,
  isTokenRefreshAuthError,
  isTokenRefreshConfigError,
  describeTokenRefreshAuthFailure,
  TokenRefreshAuthError,
} from "@/lib/token-refresh";

const mockPost = vi.mocked(axios.post);
const mockUpdate = vi.mocked(prisma.connectedAccount.update);
const mockFindMany = vi.mocked(prisma.connectedAccount.findMany);
const mockUserFindUnique = vi.mocked(prisma.user.findUnique);
const mockEmail = vi.mocked(sendTokenExpiryEmail);
const mockRecordAlert = vi.mocked(recordAlert);
const mockResolveAlert = vi.mocked(resolveAlert);

function makeAccount(overrides: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "acc-yt-001",
    userId: "user-001",
    platform: "YOUTUBE",
    platformUserId: "UC_abc123",
    username: "MyYouTubeChannel",
    accessToken: "enc:old-access-token",
    refreshToken: "enc:old-refresh-token",
    tokenExpiresAt: new Date(Date.now() + 3600 * 1000),
    disconnectedAt: null,
    provider: "YOUTUBE_DIRECT",
    providerAccountId: null,
    boostedFacebookCrosspost: null,
    boostedFacebookScrapeUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    campaignId: null,
    displayName: null,
    profilePictureUrl: null,
    followersCount: null,
    followsCount: null,
    mediaCount: null,
    biography: null,
    website: null,
    profileSyncedAt: null,
    fbPageId: null,
    fbPageName: null,
    pageAccessToken: null,
    browserCookies: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    proxyUrl: null,
    fingerprintSeed: null,
    needsReauthAt: null,
    syncOkAt: null,
    syncErrorAt: null,
    syncErrorKind: null,
    syncFailingSince: null,
    syncFailCount: 0,
    providerPlatformSlug: null,
    boostedScanCompletedAt: null,
    boostedFacebookSyncState: null,
    boostedFeedSyncState: null,
    ...overrides,
  };
}

/**
 * `vi.stubEnv` only accepts strings, so a var that was NEVER SET (the actual
 * production shape — `process.env.GOOGLE_CLIENT_ID` is `undefined`, not `""`)
 * has to be simulated with `delete` and restored by hand.
 */
async function withDeletedEnv(name: string, fn: () => Promise<void>): Promise<void> {
  const original = process.env[name];
  delete process.env[name];
  try {
    expect(process.env[name]).toBeUndefined();
    await fn();
  } finally {
    if (original === undefined) delete process.env[name];
    else process.env[name] = original;
  }
}

/** An axios-shaped rejection carrying an OAuth error body. */
function oauthRejection(error: string, description = "") {
  return Object.assign(new Error(`Request failed with status code 400`), {
    response: { status: 400, data: { error, error_description: description } },
  });
}

function bodyOf(callIndex = 0): string {
  const [, body] = mockPost.mock.calls[callIndex];
  return body instanceof URLSearchParams ? body.toString() : String(body);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  // Fully-configured service is the baseline; each test breaks what it needs.
  vi.stubEnv("GOOGLE_CLIENT_ID", "test-google-client-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-google-client-secret");
  vi.stubEnv("TIKTOK_CLIENT_KEY", "test-tiktok-client-key");
  vi.stubEnv("TIKTOK_CLIENT_SECRET", "test-tiktok-client-secret");
});

// ─── YouTube preflight ────────────────────────────────────────────────────────

describe("refreshYouTubeToken — credential preflight (the outage's root cause)", () => {
  it("throws CONFIG WITHOUT calling Google when GOOGLE_CLIENT_ID is truly absent", async () => {
    await withDeletedEnv("GOOGLE_CLIENT_ID", async () => {
      const err = await refreshYouTubeToken(makeAccount()).catch((e) => e);

      expect(isTokenRefreshAuthError(err)).toBe(true);
      expect((err as TokenRefreshAuthError).kind).toBe("CONFIG");
      expect((err as TokenRefreshAuthError).platform).toBe("YOUTUBE");
      expect((err as TokenRefreshAuthError).providerError).toBe(
        "missing_client_credentials",
      );
      expect((err as Error).message).toContain("GOOGLE_CLIENT_ID");
      // The whole point: nothing goes on the wire, so there is no request body
      // for the literal string "undefined" to appear in.
      expect(mockPost).not.toHaveBeenCalled();
      expect(mockUpdate).not.toHaveBeenCalled();
    });
  });

  it("throws CONFIG WITHOUT calling Google when GOOGLE_CLIENT_SECRET is truly absent", async () => {
    await withDeletedEnv("GOOGLE_CLIENT_SECRET", async () => {
      const err = await refreshYouTubeToken(makeAccount()).catch((e) => e);

      expect(isTokenRefreshConfigError(err)).toBe(true);
      expect((err as Error).message).toContain("GOOGLE_CLIENT_SECRET");
      expect(mockPost).not.toHaveBeenCalled();
    });
  });

  it("throws CONFIG WITHOUT calling Google when the vars are set to the EMPTY STRING", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");

    const err = await refreshYouTubeToken(makeAccount()).catch((e) => e);

    expect(isTokenRefreshConfigError(err)).toBe(true);
    // Both are reported, not just the first.
    expect((err as Error).message).toContain("GOOGLE_CLIENT_ID");
    expect((err as Error).message).toContain("GOOGLE_CLIENT_SECRET");
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("throws CONFIG WITHOUT calling Google when a var is whitespace-only", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "   \n");

    const err = await refreshYouTubeToken(makeAccount()).catch((e) => e);

    expect(isTokenRefreshConfigError(err)).toBe(true);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("classifies the preflight refusal as CONFIG, never GRANT — nobody must reconnect", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "");

    const err = (await refreshYouTubeToken(makeAccount()).catch(
      (e) => e,
    )) as TokenRefreshAuthError;

    expect(err.kind).not.toBe("GRANT");
    const text = describeTokenRefreshAuthFailure(err);
    expect(text).toMatch(/no user action/i);
    expect(text).toContain("GOOGLE_CLIENT_ID");
  });

  it("sends the configured credentials — and the body can never contain 'undefined' (both-set happy path)", async () => {
    mockPost.mockResolvedValueOnce({
      data: { access_token: "new-access", expires_in: 3600 },
    });
    mockUpdate.mockResolvedValueOnce({} as ConnectedAccount);

    await refreshYouTubeToken(makeAccount());

    expect(mockPost).toHaveBeenCalledTimes(1);
    const [url, body] = mockPost.mock.calls[0];
    expect(url).toBe("https://oauth2.googleapis.com/token");
    const params = body as URLSearchParams;
    expect(params.get("client_id")).toBe("test-google-client-id");
    expect(params.get("client_secret")).toBe("test-google-client-secret");
    expect(params.get("grant_type")).toBe("refresh_token");
    // Regression pin: the outage's literal signature was
    // `client_id=undefined&client_secret=undefined`.
    expect(bodyOf()).not.toContain("undefined");
    expect(bodyOf()).toContain("client_id=test-google-client-id");
  });
});

// ─── TikTok preflight (same bug, same file) ───────────────────────────────────

describe("refreshTikTokToken — credential preflight", () => {
  const tiktokAccount = () =>
    makeAccount({
      id: "acc-tt-001",
      platform: "TIKTOK",
      provider: "TIKTOK_DIRECT",
      refreshToken: "enc:tt-refresh",
    });

  it("throws CONFIG WITHOUT calling TikTok when TIKTOK_CLIENT_KEY is truly absent", async () => {
    await withDeletedEnv("TIKTOK_CLIENT_KEY", async () => {
      const err = await refreshTikTokToken(tiktokAccount()).catch((e) => e);

      expect(isTokenRefreshConfigError(err)).toBe(true);
      expect((err as TokenRefreshAuthError).platform).toBe("TIKTOK");
      expect((err as Error).message).toContain("TIKTOK_CLIENT_KEY");
      expect(mockPost).not.toHaveBeenCalled();
    });
  });

  it("throws CONFIG WITHOUT calling TikTok when TIKTOK_CLIENT_SECRET is the empty string", async () => {
    vi.stubEnv("TIKTOK_CLIENT_SECRET", "");

    const err = await refreshTikTokToken(tiktokAccount()).catch((e) => e);

    expect(isTokenRefreshConfigError(err)).toBe(true);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("sends the configured credentials — and the body can never contain 'undefined'", async () => {
    mockPost.mockResolvedValueOnce({
      data: {
        access_token: "tt-new",
        refresh_token: "tt-new-refresh",
        expires_in: 86400,
      },
    });
    mockUpdate.mockResolvedValueOnce({} as ConnectedAccount);

    await refreshTikTokToken(tiktokAccount());

    const params = mockPost.mock.calls[0][1] as URLSearchParams;
    expect(params.get("client_key")).toBe("test-tiktok-client-key");
    expect(params.get("client_secret")).toBe("test-tiktok-client-secret");
    expect(bodyOf()).not.toContain("undefined");
  });
});

// ─── "undefined" can never reach an outbound body, from ANY path ─────────────

describe("the literal string 'undefined' can never reach an outbound body", () => {
  const brokenStates: Array<[string, () => void]> = [
    ["GOOGLE_CLIENT_ID empty", () => vi.stubEnv("GOOGLE_CLIENT_ID", "")],
    ["GOOGLE_CLIENT_SECRET empty", () => vi.stubEnv("GOOGLE_CLIENT_SECRET", "")],
    ["both empty", () => {
      vi.stubEnv("GOOGLE_CLIENT_ID", "");
      vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
    }],
    ["GOOGLE_CLIENT_ID whitespace", () => vi.stubEnv("GOOGLE_CLIENT_ID", " ")],
  ];

  for (const [label, breakIt] of brokenStates) {
    it(`YouTube: never POSTs with ${label}`, async () => {
      breakIt();
      await refreshYouTubeToken(makeAccount()).catch(() => {});
      expect(mockPost).not.toHaveBeenCalled();
    });
  }

  it("YouTube: fully-absent vars never POST either", async () => {
    await withDeletedEnv("GOOGLE_CLIENT_ID", async () => {
      await withDeletedEnv("GOOGLE_CLIENT_SECRET", async () => {
        await refreshYouTubeToken(makeAccount()).catch(() => {});
        expect(mockPost).not.toHaveBeenCalled();
      });
    });
  });

  it("across every POST this module can make, no serialized body contains 'undefined'", async () => {
    mockPost.mockResolvedValue({
      data: { access_token: "a", refresh_token: "r", expires_in: 3600 },
    });
    mockUpdate.mockResolvedValue({} as ConnectedAccount);

    await refreshYouTubeToken(makeAccount());
    await refreshTikTokToken(
      makeAccount({ platform: "TIKTOK", refreshToken: "enc:tt" }),
    );

    expect(mockPost.mock.calls.length).toBe(2);
    for (let i = 0; i < mockPost.mock.calls.length; i++) {
      expect(bodyOf(i)).not.toContain("undefined");
    }
  });
});

// ─── Provider refusal classification ──────────────────────────────────────────

describe("provider refusal classification", () => {
  it("maps Google's invalid_client to CONFIG (our OAuth client, not the user's grant)", async () => {
    mockPost.mockRejectedValueOnce(
      oauthRejection("invalid_client", "The OAuth client was not found."),
    );

    const err = (await refreshYouTubeToken(makeAccount()).catch(
      (e) => e,
    )) as TokenRefreshAuthError;

    expect(isTokenRefreshAuthError(err)).toBe(true);
    expect(err.kind).toBe("CONFIG");
    expect(err.providerError).toBe("invalid_client");
    expect(describeTokenRefreshAuthFailure(err)).toMatch(/no user action/i);
  });

  it("maps unauthorized_client to CONFIG", async () => {
    mockPost.mockRejectedValueOnce(oauthRejection("unauthorized_client"));

    const err = await refreshYouTubeToken(makeAccount()).catch((e) => e);

    expect(isTokenRefreshConfigError(err)).toBe(true);
  });

  it("maps invalid_grant to GRANT — this user really must reconnect", async () => {
    mockPost.mockRejectedValueOnce(oauthRejection("invalid_grant", "Token has been expired or revoked."));

    const err = (await refreshYouTubeToken(makeAccount()).catch(
      (e) => e,
    )) as TokenRefreshAuthError;

    expect(isTokenRefreshAuthError(err)).toBe(true);
    expect(err.kind).toBe("GRANT");
    expect(isTokenRefreshConfigError(err)).toBe(false);
    expect(describeTokenRefreshAuthFailure(err)).toMatch(/reconnect/i);
  });

  it("leaves a transient/network failure a PLAIN Error so existing retry handling is untouched", async () => {
    mockPost.mockRejectedValueOnce(new Error("socket hang up"));

    const err = await refreshYouTubeToken(makeAccount()).catch((e) => e);

    expect(isTokenRefreshAuthError(err)).toBe(false);
    expect((err as Error).message).toBe("socket hang up");
  });

  it("classifies TikTok's 200-with-error-body refusal too", async () => {
    mockPost.mockResolvedValueOnce({
      data: { error: "invalid_client", error_description: "client_key invalid" },
    });

    const err = await refreshTikTokToken(
      makeAccount({ platform: "TIKTOK", refreshToken: "enc:tt" }),
    ).catch((e) => e);

    expect(isTokenRefreshConfigError(err)).toBe(true);
    // A refusal must never be persisted as if it were a fresh token.
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

// ─── refreshExpiringTokens: opposite remediations must not be collapsed ──────

describe("refreshExpiringTokens — CONFIG faults alert the operator, GRANT faults email the user", () => {
  const expiring = (overrides: Partial<ConnectedAccount> = {}) =>
    makeAccount({ tokenExpiresAt: new Date(Date.now() - 1000), ...overrides });

  it("raises a CRITICAL alert and does NOT email users when the fault is CONFIG", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", ""); // whole-service misconfiguration
    mockFindMany.mockResolvedValueOnce([
      expiring({ id: "a1", userId: "u1" }),
      expiring({ id: "a2", userId: "u2" }),
    ] as ConnectedAccount[]);

    await refreshExpiringTokens();

    // No provider call, so no "undefined" anywhere.
    expect(mockPost).not.toHaveBeenCalled();
    // The users are NOT told to reconnect — reconnecting cannot fix this.
    expect(mockEmail).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    const alert = mockRecordAlert.mock.calls[0][0];
    expect(alert.severity).toBe("CRITICAL");
    expect(alert.code).toBe("TOKEN_REFRESH_CONFIG_FAILED");
    expect(alert.message).toMatch(/YOUTUBE/);
    const context = alert.context as Record<string, unknown>;
    expect(context.operatorFixable).toBe(true);
    expect(context.affectedAccounts).toBe(2);
    expect(context.affectedUsers).toBe(2);
    expect(context.requiredEnvVars).toEqual([
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
    ]);
  });

  it("still emails the user (and raises NO config alert) when the grant is genuinely dead", async () => {
    mockFindMany.mockResolvedValueOnce([
      expiring({ id: "a1", userId: "u1" }),
    ] as ConnectedAccount[]);
    mockPost.mockRejectedValueOnce(oauthRejection("invalid_grant"));
    // Production selects `{ email: true }`; the mock's declared type is the
    // full row, so widen at the boundary rather than build a 78-field fixture.
    mockUserFindUnique.mockResolvedValueOnce({
      email: "creator@example.com",
    } as unknown as User);

    await refreshExpiringTokens();

    expect(mockEmail).toHaveBeenCalledTimes(1);
    expect(mockEmail.mock.calls[0][0]).toBe("creator@example.com");
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("still emails the user for a transient failure (unchanged behaviour)", async () => {
    mockFindMany.mockResolvedValueOnce([
      expiring({ id: "a1", userId: "u1" }),
    ] as ConnectedAccount[]);
    mockPost.mockRejectedValueOnce(new Error("ECONNRESET"));
    // Production selects `{ email: true }`; the mock's declared type is the
    // full row, so widen at the boundary rather than build a 78-field fixture.
    mockUserFindUnique.mockResolvedValueOnce({
      email: "creator@example.com",
    } as unknown as User);

    await refreshExpiringTokens();

    expect(mockEmail).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("separates the two classes in the SAME sweep — operator alert AND the dead-grant email", async () => {
    mockFindMany.mockResolvedValueOnce([
      expiring({ id: "a1", userId: "u1", platform: "YOUTUBE" }),
      expiring({
        id: "a2",
        userId: "u2",
        platform: "TIKTOK",
        refreshToken: "enc:tt",
      }),
    ] as ConnectedAccount[]);
    // YouTube: our client is wrong (CONFIG). TikTok: this grant is dead (GRANT).
    mockPost
      .mockRejectedValueOnce(oauthRejection("invalid_client"))
      .mockRejectedValueOnce(oauthRejection("invalid_grant"));
    mockUserFindUnique.mockResolvedValueOnce({
      email: "tiktok-user@example.com",
    } as unknown as User);

    await refreshExpiringTokens();

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0].entityId).toBe("YOUTUBE");
    // Only the GRANT user is emailed.
    expect(mockEmail).toHaveBeenCalledTimes(1);
    expect(mockEmail.mock.calls[0][0]).toBe("tiktok-user@example.com");
  });
});

// ─── ...and clearing the CONFIG alert again (#1419 follow-up) ────────────────
//
// The CRITICAL above says "our OAuth client is misconfigured on this service".
// Nothing ever closed that row, so a corrected secret left it re-notifying
// every digest until a human cleared it by hand.
//
// resolveAlert's OWN primitives are covered in lib/alerts/__tests__/resolve.test.ts.
// What is pinned HERE is the CALL SITE: which evidence clears the row (a
// platform ATTEMPTED this run with no CONFIG fault) and which fingerprint it
// clears (entityType "platform" / entityId the platform).
describe("refreshExpiringTokens — the CONFIG alert auto-resolves per platform", () => {
  const expiring = (overrides: Partial<ConnectedAccount> = {}) =>
    makeAccount({ tokenExpiresAt: new Date(Date.now() - 1000), ...overrides });

  /** A provider response both refreshers accept as a clean rotation. */
  const freshTokens = {
    data: { access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 },
  };

  it("a platform that refreshed cleanly resolves EXACTLY that platform's row", async () => {
    mockFindMany.mockResolvedValueOnce([
      expiring({ id: "a1", userId: "u1", platform: "YOUTUBE" }),
    ] as ConnectedAccount[]);
    mockPost.mockResolvedValue(freshTokens);

    await refreshExpiringTokens();

    expect(mockRecordAlert).not.toHaveBeenCalled();
    // Exact four-key tuple: the fingerprint is
    // sha256(source:code:entityType:entityId), so a wrong entityId would clear
    // a DIFFERENT platform's still-broken row.
    expect(mockResolveAlert).toHaveBeenCalledExactlyOnceWith({
      source: "cron/token-refresh",
      code: "TOKEN_REFRESH_CONFIG_FAILED",
      entityType: "platform",
      entityId: "YOUTUBE",
    });
  });

  it("a MIXED sweep resolves ONLY the recovered platform, never the still-broken one", async () => {
    // The cross-entity isolation proof. TikTok recovering must not clear
    // YouTube's row, and vice versa.
    mockFindMany.mockResolvedValueOnce([
      expiring({ id: "a1", userId: "u1", platform: "YOUTUBE" }),
      expiring({
        id: "a2",
        userId: "u2",
        platform: "TIKTOK",
        refreshToken: "enc:tt",
      }),
    ] as ConnectedAccount[]);
    // YouTube rotates cleanly. TikTok's refusal is invalid_client — OUR client
    // is wrong, i.e. exactly the CONFIG fault this alert reports.
    mockPost
      .mockResolvedValueOnce(freshTokens)
      .mockRejectedValueOnce(oauthRejection("invalid_client"));

    await refreshExpiringTokens();

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0].entityId).toBe("TIKTOK");

    expect(mockResolveAlert).toHaveBeenCalledExactlyOnceWith({
      source: "cron/token-refresh",
      code: "TOKEN_REFRESH_CONFIG_FAILED",
      entityType: "platform",
      entityId: "YOUTUBE",
    });
  });

  it("a platform with NO accounts in this run is NOT resolved — silence is not proof", async () => {
    mockFindMany.mockResolvedValueOnce([
      expiring({ id: "a1", userId: "u1", platform: "YOUTUBE" }),
    ] as ConnectedAccount[]);
    mockPost.mockResolvedValue(freshTokens);

    await refreshExpiringTokens();

    // TikTok's client may still be misconfigured — this sweep learned nothing
    // about it, so its row must stay OPEN.
    const resolvedIds = mockResolveAlert.mock.calls.map(
      (c) => (c[0] as { entityId: string }).entityId,
    );
    expect(resolvedIds).toEqual(["YOUTUBE"]);
  });

  it("an empty sweep resolves nothing at all", async () => {
    mockFindMany.mockResolvedValueOnce([] as ConnectedAccount[]);

    await refreshExpiringTokens();

    expect(mockResolveAlert).not.toHaveBeenCalled();
  });

  it("a resolveAlert that REJECTS never aborts the rest of the sweep", async () => {
    mockFindMany.mockResolvedValueOnce([
      expiring({ id: "a1", userId: "u1", platform: "YOUTUBE" }),
      expiring({
        id: "a2",
        userId: "u2",
        platform: "TIKTOK",
        refreshToken: "enc:tt",
      }),
    ] as ConnectedAccount[]);
    mockPost.mockResolvedValue(freshTokens);
    mockResolveAlert.mockRejectedValueOnce(new Error("db down"));

    await expect(refreshExpiringTokens()).resolves.toBeUndefined();

    // The SECOND platform is still reached — one failing resolve must not
    // swallow the platform behind it.
    const resolvedIds = mockResolveAlert.mock.calls.map(
      (c) => (c[0] as { entityId: string }).entityId,
    );
    expect(resolvedIds).toEqual(["YOUTUBE", "TIKTOK"]);
    // Both accounts still got their new tokens persisted.
    expect(mockUpdate).toHaveBeenCalledTimes(2);
  });
});
