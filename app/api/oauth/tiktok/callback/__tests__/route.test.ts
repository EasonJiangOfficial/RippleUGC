/**
 * Tests for GET /api/oauth/tiktok/callback — wizard-return matrix (NEW-2).
 *
 * The direct (reviewer) TikTok callback must route EVERY terminal branch back
 * to the join wizard when an account-level connect carries a validated
 * wizard_return cookie — success, recycled-success, and every failure
 * (provider-mismatch, invalid-state, denial, account-conflict) — instead of
 * hard-coding /accounts and ejecting a mobile / popup-blocked creator (P2-2).
 * A MALICIOUS cookie must be rejected at read time (no open redirect).
 *
 * Real: the wizard-fail helper (tiktokFail), popupCloseOrRedirect,
 * readWizardReturnCookie, isReviewer, the alert wrapper. Mocked: session,
 * token/profile HTTP, prisma, and the post-success side-effects.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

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

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockVerifyOAuthNonce = vi.fn();
const mockConsumePkce = vi.fn();
vi.mock("@/lib/oauth-state", () => ({
  verifyOAuthNonce: (...args: unknown[]) => mockVerifyOAuthNonce(...args),
  consumePkceVerifier: (...args: unknown[]) => mockConsumePkce(...args),
}));

const mockUpsert = vi.fn();
const mockAccountFindFirst = vi.fn();
const mockCampaignFindFirst = vi.fn();
const mockBrandFindMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      upsert: (...args: unknown[]) => mockUpsert(...args),
      findFirst: (...args: unknown[]) => mockAccountFindFirst(...args),
    },
    campaign: { findFirst: (...args: unknown[]) => mockCampaignFindFirst(...args) },
    brandMembership: { findMany: (...args: unknown[]) => mockBrandFindMany(...args) },
  },
}));

vi.mock("@/lib/encrypt", () => ({
  encrypt: (s: string) => `enc(${s})`,
  decrypt: (s: string) => s.replace(/^enc\(|\)$/g, ""),
}));
vi.mock("@/lib/sync/tiktok-sync", () => ({
  syncTikTokPosts: vi.fn().mockResolvedValue(undefined),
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
  syncAllGroupInspirationsForCreator: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/connected-account/dedupe", () => ({
  dedupeConnectedAccounts: vi
    .fn()
    .mockResolvedValue({ removedAccountIds: [], rePointed: 0 }),
}));
vi.mock("@/lib/connected-account/claim-guard", () => ({
  findConflictingClaim: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/connected-account/trial-fingerprint", () => ({
  recordFingerprintAndEnforce: vi.fn().mockResolvedValue({ recycled: false }),
}));
const mockRetirePublicHandle = vi.fn();
vi.mock("@/lib/connected-account/public-handle-upgrade", () => ({
  retireMatchingPublicHandleAfterConnect: (...args: unknown[]) =>
    mockRetirePublicHandle(...args),
}));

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

vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
vi.stubEnv("TIKTOK_CLIENT_KEY", "test-key");
vi.stubEnv("TIKTOK_CLIENT_SECRET", "test-secret");

import { GET } from "@/app/api/oauth/tiktok/callback/route";
import { findConflictingClaim } from "@/lib/connected-account/claim-guard";
import { recordFingerprintAndEnforce } from "@/lib/connected-account/trial-fingerprint";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const WIZARD_COOKIE = "/campaigns/join?master=abc";

function makeReq(
  params: Record<string, string>,
  cookies?: Record<string, string>,
): NextRequest {
  const url = new URL("https://app.example.com/api/oauth/tiktok/callback");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const req = new NextRequest(url.toString());
  if (cookies) {
    for (const [k, v] of Object.entries(cookies)) req.cookies.set(k, v);
  }
  return req;
}

function sessionReviewer(userId = "rev-1") {
  return {
    session: { user: { id: userId, email: null, adminRole: "REVIEWER" } },
    userId,
    error: null,
  };
}
function sessionNonReviewer(userId = "user-1") {
  return {
    session: { user: { id: userId, email: null, adminRole: "USER" } },
    userId,
    error: null,
  };
}

function tokenRes() {
  return {
    data: {
      access_token: "tt-access",
      refresh_token: "tt-refresh",
      expires_in: 86400,
      open_id: "tt-open-1",
    },
  };
}
function userInfoRes() {
  return {
    data: {
      data: {
        user: {
          open_id: "tt-open-1",
          display_name: "Creator",
          username: "creator",
          avatar_url: "https://cdn/a.jpg",
          follower_count: 10,
          following_count: 2,
          video_count: 5,
        },
      },
    },
  };
}

/** Wire up a full happy token-exchange path (used by success/recycled/conflict). */
function armHappyExchange() {
  mockConsumePkce.mockResolvedValueOnce("verifier");
  mockAxiosPost.mockResolvedValueOnce(tokenRes());
  mockAxiosGet.mockResolvedValueOnce(userInfoRes());
  mockUpsert.mockResolvedValueOnce({ id: "acc-tt-1" });
  mockAccountFindFirst.mockResolvedValueOnce({
    id: "acc-tt-1",
    username: "creator",
    platform: "TIKTOK",
  });
}

describe("GET /api/oauth/tiktok/callback — wizard-return matrix (NEW-2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBrandFindMany.mockResolvedValue([]);
    mockVerifyOAuthNonce.mockResolvedValue(true);
  });

  it("provider-mismatch (non-reviewer) returns to the WIZARD WITH the error param", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionNonReviewer());
    const res = await GET(
      makeReq({ code: "c", state: "n" }, { wizard_return: WIZARD_COOKIE }),
    );
    const body = await res.text();
    expect(body).toContain("/campaigns/join?master=abc");
    expect(body).toContain("error=provider_mismatch");
    expect(body).not.toContain(`${ACCOUNTS_SURFACE_PATH}&error`);
  });

  it("invalid-state returns to the WIZARD WITH the error param", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionReviewer());
    mockVerifyOAuthNonce.mockResolvedValueOnce(false);
    const res = await GET(
      makeReq({ code: "c", state: "bad" }, { wizard_return: WIZARD_COOKIE }),
    );
    const body = await res.text();
    expect(body).toContain("/campaigns/join?master=abc");
    expect(body).toContain("error=invalid_state");
  });

  it("denial returns to the WIZARD WITH the error param", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionReviewer());
    const res = await GET(
      makeReq(
        { state: "n", error: "access_denied" },
        { wizard_return: WIZARD_COOKIE },
      ),
    );
    const body = await res.text();
    expect(body).toContain("/campaigns/join?master=abc");
    expect(body).toContain("error=tiktok_denied");
  });

  it("account-conflict returns to the WIZARD WITH the error param", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionReviewer());
    mockConsumePkce.mockResolvedValueOnce("verifier");
    mockAxiosPost.mockResolvedValueOnce(tokenRes());
    mockAxiosGet.mockResolvedValueOnce(userInfoRes());
    vi.mocked(findConflictingClaim).mockResolvedValueOnce({
      id: "other-row",
    } as never);
    const res = await GET(
      makeReq({ code: "c", state: "n" }, { wizard_return: WIZARD_COOKIE }),
    );
    const body = await res.text();
    expect(body).toContain("/campaigns/join?master=abc");
    expect(body).toContain("error=account_in_use");
  });

  it("ordinary success returns to the WIZARD", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionReviewer());
    armHappyExchange();
    const res = await GET(
      makeReq({ code: "c", state: "n" }, { wizard_return: WIZARD_COOKIE }),
    );
    const body = await res.text();
    expect(body).toContain("/campaigns/join?master=abc");
    expect(body).toContain("success=tiktok");
  });

  it("recycled-success returns to the WIZARD with the trial notice", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionReviewer());
    armHappyExchange();
    vi.mocked(recordFingerprintAndEnforce).mockResolvedValueOnce({
      recycled: true,
    });
    const res = await GET(
      makeReq({ code: "c", state: "n" }, { wizard_return: WIZARD_COOKIE }),
    );
    const body = await res.text();
    expect(body).toContain("/campaigns/join?master=abc");
    expect(body).toContain("success=tiktok");
    expect(body).toContain("notice=trial_recycled");
    expect(body).not.toContain(`${ACCOUNTS_SURFACE_PATH}&success`);
  });

  it("a MALICIOUS wizard_return cookie is REJECTED → failure lands on /accounts", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionReviewer());
    const res = await GET(
      makeReq(
        { state: "n", error: "access_denied" },
        { wizard_return: "https://evil.com/steal" },
      ),
    );
    const body = await res.text();
    expect(body).toContain(`${ACCOUNTS_SURFACE_PATH}&error=tiktok_denied`);
    expect(body).not.toContain("evil.com");
  });
});

/* ------------------------------------------------------------------ *
 * Session-absent: the direct TikTok callback used to `return error` (a bare
 * JSON 401) — stranding the tab. It must now degrade gracefully, transport-aware
 * (matching the Instagram callback).
 * ------------------------------------------------------------------ */
describe("tiktok/callback — session absent degrades gracefully (no bare 401)", () => {
  function sessionAbsent() {
    return {
      session: null,
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("redirect transport → 302 to /auth/notice, resuming the SAME connect (campaignId + transport)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockRequireSession.mockResolvedValueOnce(sessionAbsent());
    const res = await GET(
      makeReq({ code: "x", state: "nonce123:camp_9" }, { oauth_transport: "redirect" }),
    );
    expect(res.status).not.toBe(401);
    expect([302, 303, 307]).toContain(res.status);
    const loc = res.headers.get("location")!;
    // Safe Browsing: an OAuth callback carrying `code`/`state` must not land
    // on a page with a password field. /auth/notice links to /login with the
    // same callbackUrl, so re-auth still resumes this connect.
    expect(loc).toContain("/auth/notice");
    const callbackUrl = decodeURIComponent(
      new URL(loc).searchParams.get("callbackUrl") ?? "",
    );
    expect(callbackUrl).toContain("/api/oauth/tiktok");
    expect(callbackUrl).toContain("campaignId=camp_9");
    expect(callbackUrl).toContain("transport=redirect");
  });

  it("popup transport → session_expired bridge (not a bare JSON 401)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockRequireSession.mockResolvedValueOnce(sessionAbsent());
    const res = await GET(makeReq({ code: "x" }, { oauth_transport: "popup" }));
    const body = await res.text();
    expect(body).toContain("session_expired");
    expect(body).not.toContain('"error":"Unauthorized"');
  });
});

/* ------------------------------------------------------------------ *
 * D10: logging in retires a tracking-only row a coach added by username.
 * The retire itself is unit-tested in
 * lib/connected-account/__tests__/public-handle-upgrade.test.ts.
 * ------------------------------------------------------------------ */
describe("tiktok/callback — retires a tracking-only row for the same handle (D10)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBrandFindMany.mockResolvedValue([]);
    mockVerifyOAuthNonce.mockResolvedValue(true);
    mockRetirePublicHandle.mockResolvedValue({
      retiredAccountIds: [],
      movedCampaignId: null,
      failed: false,
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("passes TikTok's real username and the saved login row", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionReviewer("student-1"));
    armHappyExchange();

    const res = await GET(makeReq({ code: "c", state: "n" }));

    expect(await res.text()).toContain("success=tiktok");
    expect(mockRetirePublicHandle).toHaveBeenCalledTimes(1);
    expect(mockRetirePublicHandle).toHaveBeenCalledWith({
      userId: "student-1",
      platform: "TIKTOK",
      username: "creator",
      loginAccountId: "acc-tt-1",
    });
  });

  it("never passes the display-name slug when TikTok returns no username", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionReviewer("student-1"));
    mockConsumePkce.mockResolvedValueOnce("verifier");
    mockAxiosPost.mockResolvedValueOnce(tokenRes());
    const info = userInfoRes();
    delete (info.data.data.user as { username?: string }).username;
    mockAxiosGet.mockResolvedValueOnce(info);
    mockUpsert.mockResolvedValueOnce({ id: "acc-tt-1" });
    mockAccountFindFirst.mockResolvedValueOnce({
      id: "acc-tt-1",
      username: "creator",
      platform: "TIKTOK",
    });

    await GET(makeReq({ code: "c", state: "n" }));

    expect(mockRetirePublicHandle).toHaveBeenCalledWith(
      expect.objectContaining({ username: null, loginAccountId: "acc-tt-1" }),
    );
  });

  it("a failed connect never reaches the retire", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionReviewer("student-1"));
    mockConsumePkce.mockResolvedValueOnce("verifier");
    mockAxiosPost.mockRejectedValueOnce(new Error("bad code"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    await GET(makeReq({ code: "c", state: "n" }));

    expect(mockRetirePublicHandle).not.toHaveBeenCalled();
  });
});
