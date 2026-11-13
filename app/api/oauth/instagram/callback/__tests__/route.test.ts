/**
 * Tests for GET /api/oauth/instagram/callback
 *
 * Now wired to the Instagram API with Instagram Login flow:
 *   - Short token via api.instagram.com/oauth/access_token (POST)
 *   - Long token via graph.instagram.com/access_token (GET)
 *   - Username fetch via graph.instagram.com/{ig_user_id} (GET)
 *
 * Covers:
 *   - No session → 401
 *   - Invalid nonce → invalid_state
 *   - error query / no code → instagram_denied
 *   - Token exchange failures → instagram_failed
 *   - Sensitive params not leaked in logs
 *   - campaignId propagated through state
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock next/server's `after` ─────────────────────────────────────────────
// The route schedules background work via `after()`, which throws when
// invoked outside a real request scope (as in this unit test). Replace it
// with a synchronous no-op runner so the happy path completes; the
// background side-effects it would schedule are already mocked below.
vi.mock("next/server", async () => {
  const actual =
    await vi.importActual<typeof import("next/server")>("next/server");
  return {
    ...actual,
    after: (cb: unknown) => {
      if (typeof cb === "function") {
        Promise.resolve((cb as () => unknown)()).catch(() => {});
      }
    },
  };
});

// ── Mock requireSession ────────────────────────────────────────────────────
const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

// ── Mock oauth-state ───────────────────────────────────────────────────────
const mockVerifyOAuthNonce = vi.fn();
vi.mock("@/lib/oauth-state", () => ({
  verifyOAuthNonce: (...args: unknown[]) => mockVerifyOAuthNonce(...args),
}));

// ── Mock prisma ────────────────────────────────────────────────────────────
const mockUpsert = vi.fn();
const mockBrandFindMany = vi.fn();
const mockCampaignFindFirst = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { upsert: (...args: unknown[]) => mockUpsert(...args) },
    brandMembership: { findMany: (...args: unknown[]) => mockBrandFindMany(...args) },
    // IDOR guard resolves campaignId ownership before honoring it.
    campaign: { findFirst: (...args: unknown[]) => mockCampaignFindFirst(...args) },
  },
}));

// ── Mock encrypt ───────────────────────────────────────────────────────────
vi.mock("@/lib/encrypt", () => ({
  encrypt: (s: string) => `enc(${s})`,
  decrypt: (s: string) => s.replace(/^enc\(|\)$/g, ""),
}));

// ── Mock downstream side-effects ───────────────────────────────────────────
vi.mock("@/lib/sync/instagram-sync", () => ({
  syncInstagramPosts: vi.fn().mockResolvedValue({ synced: 0, errors: 0 }),
}));
vi.mock("@/lib/instagram/profile", () => ({
  syncProfileForAccount: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/queue", () => ({
  matchJobId: (id: string) => `match-user-${id}-${Math.floor(Date.now() / 60_000)}`,
  matchQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock("@/lib/matching/migrate-links", () => ({
  migrateLinksAfterReconnect: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  syncBrandInspirationForCreator: vi.fn().mockResolvedValue(undefined),
}));
// Happy path: the account is not already claimed by another RippleUGC user.
vi.mock("@/lib/connected-account/claim-guard", () => ({
  findConflictingClaim: vi.fn().mockResolvedValue(null),
}));
// Happy path: not a trial-recycle (no fingerprint conflict).
vi.mock("@/lib/connected-account/trial-fingerprint", () => ({
  recordFingerprintAndEnforce: vi.fn().mockResolvedValue({ recycled: false }),
}));
vi.mock("@/lib/connected-account/dedupe", () => ({
  dedupeConnectedAccounts: vi
    .fn()
    .mockResolvedValue({ removedAccountIds: [], rePointed: 0 }),
}));
// D10: the retire is unit-tested in
// lib/connected-account/__tests__/public-handle-upgrade.test.ts.
const mockRetirePublicHandle = vi.fn();
vi.mock("@/lib/connected-account/public-handle-upgrade", () => ({
  retireMatchingPublicHandleAfterConnect: (...args: unknown[]) =>
    mockRetirePublicHandle(...args),
}));

// ── Mock axios ─────────────────────────────────────────────────────────────
const mockAxiosPost = vi.fn();
const mockAxiosGet = vi.fn();
vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: (...args: unknown[]) => mockAxiosPost(...args),
      get: (...args: unknown[]) => mockAxiosGet(...args),
      isAxiosError: actual.isAxiosError,
    },
    isAxiosError: actual.isAxiosError,
  };
});

// ── Env stubs ──────────────────────────────────────────────────────────────
vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
vi.stubEnv("INSTAGRAM_APP_ID", "test-app-id");
vi.stubEnv("INSTAGRAM_APP_SECRET", "test-app-secret");

import { GET } from "@/app/api/oauth/instagram/callback/route";
import { recordFingerprintAndEnforce } from "@/lib/connected-account/trial-fingerprint";
import { findConflictingClaim } from "@/lib/connected-account/claim-guard";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

function makeReq(
  params: Record<string, string>,
  cookies?: Record<string, string>,
): NextRequest {
  const url = new URL("https://app.example.com/api/oauth/instagram/callback");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const req = new NextRequest(url.toString());
  if (cookies) {
    for (const [k, v] of Object.entries(cookies)) req.cookies.set(k, v);
  }
  return req;
}

const WIZARD_COOKIE = "/campaigns/join?master=abc";

function shortTokenRes(userId: string | number = "17841405822304914") {
  // Production code uses transformResponse: [identity] so res.data is raw text.
  // Mock that here as a string so the regex parser can extract user_id without
  // losing precision on big integers (>MAX_SAFE_INTEGER).
  const userIdJson =
    typeof userId === "string" ? `"${userId}"` : String(userId);
  return {
    data: `{"access_token":"short-token","user_id":${userIdJson}}`,
    status: 200,
    statusText: "OK",
    headers: {},
    config: {
      headers: {},
      url: "https://api.instagram.com/oauth/access_token",
      method: "post",
    },
  };
}

function longTokenRes() {
  return {
    data: { access_token: "long-token", token_type: "bearer", expires_in: 5184000 },
    status: 200,
    statusText: "OK",
    headers: {},
    config: {
      headers: {},
      url: "https://graph.instagram.com/access_token",
      method: "get",
    },
  };
}

function usernameRes(username = "myuser") {
  return {
    data: { username, id: "17841405822304914" },
    status: 200,
    statusText: "OK",
    headers: {},
    config: {
      headers: {},
      url: "https://graph.instagram.com/17841405822304914",
      method: "get",
    },
  };
}

function sessionOk(userId = "test-user-1") {
  // The direct IG callback is reviewer-only (see isReviewer guard in the
  // route): USER/ADMIN are routed to the Post-for-Me callback at OAuth-start
  // time. A valid session reaching this route therefore carries the
  // REVIEWER adminRole.
  return {
    session: {
      user: { id: userId, email: null, adminRole: "REVIEWER" },
    },
    userId,
    error: null,
  };
}

function sessionUnauthorized() {
  const { NextResponse } = require("next/server") as typeof import("next/server");
  return {
    userId: null,
    error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
  };
}

describe("GET /api/oauth/instagram/callback (IG Login flow)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBrandFindMany.mockResolvedValue([]);
    mockUpsert.mockResolvedValue({ id: "acc-1" });
    // Default: the campaignId in state IS owned by the session user.
    mockCampaignFindFirst.mockResolvedValue({ id: "camp-abc-123" });
  });

  // ── Session guard ─────────────────────────────────────────────────────

  it("redirects with session_expired when no session (popup-friendly)", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionUnauthorized());
    const res = await GET(makeReq({ code: "c", state: "n" }));
    // Returns popup-close HTML instead of raw 401 JSON, so the popup closes
    // and the parent shows a useful toast. The status is 4xx, not 200: an
    // anonymous crawler always lands on this branch, and a 200 made every
    // /api/oauth/*/callback a permanently crawlable HTML page whose whole body
    // was an inline script — the redirect-kit shape Google Safe Browsing
    // scores as deceptive. Browsers still render and execute a 4xx body, so
    // the popup behaves exactly as before.
    expect(res.status).toBe(400);
    const body = await res.text();
    expect(body).toContain("session_expired");
  });

  // ── Nonce / CSRF ──────────────────────────────────────────────────────

  it("redirects with error=invalid_state when nonce is invalid", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(false);
    const res = await GET(makeReq({ code: "c", state: "bad" }));
    expect(await res.text()).toContain("invalid_state");
  });

  it("redirects with error=invalid_state when state is missing", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(false);
    const res = await GET(makeReq({ code: "c" }));
    expect(await res.text()).toContain("invalid_state");
  });

  // ── Error param / no code ─────────────────────────────────────────────

  it("redirects with instagram_denied when error query param is present", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    const res = await GET(makeReq({ state: "n", error: "access_denied" }));
    expect(await res.text()).toContain("instagram_denied");
  });

  it("redirects with instagram_denied when no code", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    const res = await GET(makeReq({ state: "n" }));
    expect(await res.text()).toContain("instagram_denied");
  });

  // ── Happy path ────────────────────────────────────────────────────────

  it("upserts ConnectedAccount and redirects success on full happy path", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    mockAxiosPost.mockResolvedValueOnce(shortTokenRes());
    mockAxiosGet
      .mockResolvedValueOnce(longTokenRes())
      .mockResolvedValueOnce(usernameRes("myuser"));

    const res = await GET(makeReq({ code: "c", state: "valid-nonce" }));

    expect(mockUpsert).toHaveBeenCalledTimes(1);
    const upsertArg = mockUpsert.mock.calls[0][0] as {
      where: { userId_platform_platformUserId: { platformUserId: string } };
      create: { username: string; accessToken: string };
    };
    expect(upsertArg.where.userId_platform_platformUserId.platformUserId).toBe(
      "17841405822304914",
    );
    expect(upsertArg.create.username).toBe("myuser");
    expect(upsertArg.create.accessToken).toBe("enc(long-token)");

    const body = await res.text();
    expect(body).toContain(`${ACCOUNTS_SURFACE_PATH}&success=instagram`);
  });

  it("retires a tracking-only row for the same @handle with the login row (D10)", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk("student-1"));
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    mockAxiosPost.mockResolvedValueOnce(shortTokenRes());
    mockAxiosGet
      .mockResolvedValueOnce(longTokenRes())
      .mockResolvedValueOnce(usernameRes("Maya.UGC"));
    mockUpsert.mockResolvedValueOnce({ id: "acc-ig-9", username: "Maya.UGC" });

    const res = await GET(makeReq({ code: "c", state: "valid-nonce" }));

    expect(await res.text()).toContain("success=instagram");
    expect(mockRetirePublicHandle).toHaveBeenCalledTimes(1);
    expect(mockRetirePublicHandle).toHaveBeenCalledWith({
      userId: "student-1",
      platform: "INSTAGRAM",
      username: "Maya.UGC",
      loginAccountId: "acc-ig-9",
    });
  });

  it("a failed connect never reaches the retire (D10)", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    mockAxiosPost.mockRejectedValueOnce(new Error("bad code"));
    await GET(makeReq({ code: "c", state: "valid-nonce" }));
    expect(mockRetirePublicHandle).not.toHaveBeenCalled();
  });

  it("propagates campaignId from state to success redirect", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    mockAxiosPost.mockResolvedValueOnce(shortTokenRes());
    mockAxiosGet
      .mockResolvedValueOnce(longTokenRes())
      .mockResolvedValueOnce(usernameRes());

    const res = await GET(
      makeReq({ code: "c", state: "valid-nonce:camp-abc-123" }),
    );

    const body = await res.text();
    expect(body).toContain("campaigns/camp-abc-123");
    // The owned campaign IS attached to the account.
    const upsertArg = mockUpsert.mock.calls[0][0] as {
      create: { campaignId?: string };
    };
    expect(upsertArg.create.campaignId).toBe("camp-abc-123");
  });

  it("IDOR guard: does NOT attach an UNOWNED campaignId and redirects to /accounts", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    mockAxiosPost.mockResolvedValueOnce(shortTokenRes());
    mockAxiosGet
      .mockResolvedValueOnce(longTokenRes())
      .mockResolvedValueOnce(usernameRes());
    // Campaign is NOT owned by this user → ownership lookup returns null.
    mockCampaignFindFirst.mockResolvedValue(null);

    const res = await GET(
      makeReq({ code: "c", state: "valid-nonce:victim-campaign-id" }),
    );

    // campaignId must be dropped from the upsert (no cross-user attach)…
    const upsertArg = mockUpsert.mock.calls[0][0] as {
      create: { campaignId?: string };
      update: { campaignId?: string };
    };
    expect(upsertArg.create.campaignId).toBeUndefined();
    expect(upsertArg.update.campaignId).toBeUndefined();
    // …and the redirect falls back to /accounts, not the victim's campaign.
    const body = await res.text();
    expect(body).toContain(`${ACCOUNTS_SURFACE_PATH}&success=instagram`);
    expect(body).not.toContain("victim-campaign-id");
  });

  // ── Token exchange failures ───────────────────────────────────────────

  it("redirects instagram_failed when short token exchange fails", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    mockAxiosPost.mockRejectedValueOnce(new Error("bad code"));
    const res = await GET(makeReq({ code: "c", state: "valid-nonce" }));
    expect(await res.text()).toContain("instagram_failed");
  });

  it("redirects instagram_failed when long token exchange fails", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    mockAxiosPost.mockResolvedValueOnce(shortTokenRes());
    mockAxiosGet.mockRejectedValueOnce(new Error("expired"));
    const res = await GET(makeReq({ code: "c", state: "valid-nonce" }));
    expect(await res.text()).toContain("instagram_failed");
  });

  it("redirects instagram_failed when username fetch fails", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    mockAxiosPost.mockResolvedValueOnce(shortTokenRes());
    mockAxiosGet
      .mockResolvedValueOnce(longTokenRes())
      .mockRejectedValueOnce(new Error("not found"));
    const res = await GET(makeReq({ code: "c", state: "valid-nonce" }));
    expect(await res.text()).toContain("instagram_failed");
  });

  // ── Sensitive data hygiene ────────────────────────────────────────────

  it("does not log client_secret or access_token in error logging", async () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);

    const axiosErr = new Error("Axios request failed") as Error & {
      isAxiosError: boolean;
      response: { status: number; data: unknown };
      config: {
        url: string;
        method: string;
        params: Record<string, string>;
      };
    };
    axiosErr.isAxiosError = true;
    axiosErr.response = {
      status: 400,
      data: { error_message: "bad code" },
    };
    axiosErr.config = {
      url: "https://api.instagram.com/oauth/access_token",
      method: "post",
      params: {
        client_secret: "SUPER_SECRET",
        code: "auth-code",
        client_id: "app-id",
      },
    };

    mockAxiosPost.mockRejectedValueOnce(axiosErr);

    await GET(makeReq({ code: "c", state: "valid-nonce" }));

    const allErrorLogs = consoleErrorSpy.mock.calls
      .map((args) => JSON.stringify(args))
      .join(" ");
    expect(allErrorLogs).not.toContain("SUPER_SECRET");

    consoleErrorSpy.mockRestore();
  });

  // ── Wizard-return matrix (NEW-2) ──────────────────────────────────────────
  // Account-level wizard connects carry a validated wizard_return cookie. Every
  // terminal branch (success, recycled-success, denial, invalid-state,
  // conflict) must route BACK to the wizard, and a MALICIOUS cookie must be
  // rejected at read time so it can never become an open redirect.

  it("recycled-success returns to the WIZARD when a valid wizard_return cookie is present", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    mockAxiosPost.mockResolvedValueOnce(shortTokenRes());
    mockAxiosGet
      .mockResolvedValueOnce(longTokenRes())
      .mockResolvedValueOnce(usernameRes());
    vi.mocked(recordFingerprintAndEnforce).mockResolvedValueOnce({
      recycled: true,
    });

    const res = await GET(
      makeReq({ code: "c", state: "valid-nonce" }, { wizard_return: WIZARD_COOKIE }),
    );
    const body = await res.text();
    expect(body).toContain("/campaigns/join?master=abc");
    expect(body).toContain("success=instagram");
    expect(body).toContain("notice=trial_recycled");
    // Never ejected to /accounts.
    expect(body).not.toContain(`${ACCOUNTS_SURFACE_PATH}&success`);
  });

  it("ordinary success returns to the WIZARD when a valid wizard_return cookie is present", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    mockAxiosPost.mockResolvedValueOnce(shortTokenRes());
    mockAxiosGet
      .mockResolvedValueOnce(longTokenRes())
      .mockResolvedValueOnce(usernameRes());

    const res = await GET(
      makeReq({ code: "c", state: "valid-nonce" }, { wizard_return: WIZARD_COOKIE }),
    );
    const body = await res.text();
    expect(body).toContain("/campaigns/join?master=abc");
    expect(body).toContain("success=instagram");
  });

  it("denial returns to the WIZARD WITH the error param when a wizard_return cookie is present", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    const res = await GET(
      makeReq({ state: "n", error: "access_denied" }, { wizard_return: WIZARD_COOKIE }),
    );
    const body = await res.text();
    expect(body).toContain("/campaigns/join?master=abc");
    expect(body).toContain("error=instagram_denied");
    expect(body).not.toContain(`${ACCOUNTS_SURFACE_PATH}&error`);
  });

  it("invalid-state returns to the WIZARD WITH the error param when a wizard_return cookie is present", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(false);
    const res = await GET(
      makeReq({ code: "c", state: "bad" }, { wizard_return: WIZARD_COOKIE }),
    );
    const body = await res.text();
    expect(body).toContain("/campaigns/join?master=abc");
    expect(body).toContain("error=invalid_state");
  });

  it("account-conflict returns to the WIZARD WITH the error param when a wizard_return cookie is present", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    mockAxiosPost.mockResolvedValueOnce(shortTokenRes());
    mockAxiosGet
      .mockResolvedValueOnce(longTokenRes())
      .mockResolvedValueOnce(usernameRes());
    vi.mocked(findConflictingClaim).mockResolvedValueOnce({
      id: "other-row",
    } as never);

    const res = await GET(
      makeReq({ code: "c", state: "valid-nonce" }, { wizard_return: WIZARD_COOKIE }),
    );
    const body = await res.text();
    expect(body).toContain("/campaigns/join?master=abc");
    expect(body).toContain("error=account_in_use");
  });

  it("a MALICIOUS wizard_return cookie is REJECTED at read time → failure lands on /accounts", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    const res = await GET(
      makeReq(
        { state: "n", error: "access_denied" },
        { wizard_return: "https://evil.com/steal" },
      ),
    );
    const body = await res.text();
    expect(body).toContain(`${ACCOUNTS_SURFACE_PATH}&error=instagram_denied`);
    expect(body).not.toContain("evil.com");
  });

  it("a protocol-relative wizard_return cookie (//evil.com) is REJECTED → /accounts", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    const res = await GET(
      makeReq(
        { state: "n", error: "access_denied" },
        { wizard_return: "//evil.com/steal" },
      ),
    );
    const body = await res.text();
    expect(body).toContain(`${ACCOUNTS_SURFACE_PATH}&error=instagram_denied`);
    expect(body).not.toContain("evil.com");
  });

  it("an OFF-ALLOWLIST in-app wizard_return cookie (/settings) is REJECTED → /accounts", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionOk());
    mockVerifyOAuthNonce.mockResolvedValueOnce(true);
    const res = await GET(
      makeReq(
        { state: "n", error: "access_denied" },
        { wizard_return: "/settings/danger" },
      ),
    );
    const body = await res.text();
    expect(body).toContain(`${ACCOUNTS_SURFACE_PATH}&error=instagram_denied`);
    expect(body).not.toContain("/settings/danger");
  });
});
