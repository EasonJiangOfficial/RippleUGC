/**
 * Tests for GET /api/oauth/youtube/callback — wizard-return matrix (NEW-2).
 *
 * The direct (reviewer) YouTube callback must route EVERY terminal branch back
 * to the join wizard when an account-level connect carries a validated
 * wizard_return cookie — success, recycled-success, and every failure
 * (provider-mismatch, invalid-state, denial, no-channel, account-conflict) —
 * instead of hard-coding /accounts (P2-2). A MALICIOUS cookie must be rejected
 * at read time (no open redirect).
 *
 * The existing sibling route.test.ts covers the pure extracted logic; this file
 * exercises the REAL handler for the cookie routing the pure test can't reach.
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
vi.mock("@/lib/oauth-state", () => ({
  verifyOAuthNonce: (...args: unknown[]) => mockVerifyOAuthNonce(...args),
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
vi.mock("@/lib/sync/youtube-sync", () => ({
  syncYouTubePosts: vi.fn().mockResolvedValue(undefined),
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
vi.mock("@/lib/connected-account/claim-guard", () => ({
  findConflictingClaim: vi.fn().mockResolvedValue(null),
}));
// The row write moved into one transaction (lib/connected-account/
// youtube-direct-connect.ts, tested on its own). This file tests redirects, so
// the write keeps resolving to whatever the test arms on mockUpsert.
vi.mock("@/lib/connected-account/youtube-direct-connect", () => ({
  saveYouTubeDirectConnection: async (args: unknown) => ({
    ok: true,
    account: await mockUpsert(args),
    convertedFrom: null,
  }),
}));
vi.mock("@/lib/connected-account/trial-fingerprint", () => ({
  recordFingerprintAndEnforce: vi.fn().mockResolvedValue({ recycled: false }),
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
vi.stubEnv("GOOGLE_CLIENT_ID", "test-client");
vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-secret");

import { GET } from "@/app/api/oauth/youtube/callback/route";
import { findConflictingClaim } from "@/lib/connected-account/claim-guard";
import { recordFingerprintAndEnforce } from "@/lib/connected-account/trial-fingerprint";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const WIZARD_COOKIE = "/campaigns/join?master=abc";

function makeReq(
  params: Record<string, string>,
  cookies?: Record<string, string>,
): NextRequest {
  const url = new URL("https://app.example.com/api/oauth/youtube/callback");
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
      access_token: "yt-access",
      refresh_token: "yt-refresh",
      expires_in: 3600,
    },
  };
}
function channelsRes(items = [{ id: "UC_1", snippet: { title: "My Chan" } }]) {
  return { data: { items } };
}

function armHappyExchange() {
  mockAxiosPost.mockResolvedValueOnce(tokenRes());
  mockAxiosGet.mockResolvedValueOnce(channelsRes());
  mockUpsert.mockResolvedValueOnce({ id: "acc-yt-1" });
  mockAccountFindFirst.mockResolvedValueOnce({
    id: "acc-yt-1",
    username: "My Chan",
    platform: "YOUTUBE",
  });
}

describe("GET /api/oauth/youtube/callback — wizard-return matrix (NEW-2)", () => {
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
    expect(body).toContain("error=youtube_denied");
  });

  it("no-channel returns to the WIZARD WITH the error param", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionReviewer());
    mockAxiosPost.mockResolvedValueOnce(tokenRes());
    mockAxiosGet.mockResolvedValueOnce(channelsRes([]));
    const res = await GET(
      makeReq({ code: "c", state: "n" }, { wizard_return: WIZARD_COOKIE }),
    );
    const body = await res.text();
    expect(body).toContain("/campaigns/join?master=abc");
    expect(body).toContain("error=youtube_no_channel");
  });

  it("account-conflict returns to the WIZARD WITH the error param", async () => {
    mockRequireSession.mockResolvedValueOnce(sessionReviewer());
    mockAxiosPost.mockResolvedValueOnce(tokenRes());
    mockAxiosGet.mockResolvedValueOnce(channelsRes());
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
    expect(body).toContain("success=youtube");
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
    expect(body).toContain("success=youtube");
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
    expect(body).toContain(`${ACCOUNTS_SURFACE_PATH}&error=youtube_denied`);
    expect(body).not.toContain("evil.com");
  });
});

/* ------------------------------------------------------------------ *
 * Session-absent: the direct YouTube callback used to `return error` (a bare
 * JSON 401). It must now degrade gracefully, transport-aware.
 * ------------------------------------------------------------------ */
describe("youtube/callback — session absent degrades gracefully (no bare 401)", () => {
  function sessionAbsent() {
    return {
      session: null,
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  beforeEach(() => {
    vi.clearAllMocks();
    mockVerifyOAuthNonce.mockResolvedValue(true);
  });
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
    expect(callbackUrl).toContain("/api/oauth/youtube");
    expect(callbackUrl).toContain("campaignId=camp_9");
    expect(callbackUrl).toContain("transport=redirect");
  });

  it("popup transport → session_expired bridge (not a bare JSON 401)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockRequireSession.mockResolvedValueOnce(sessionAbsent());
    const res = await GET(
      makeReq({ code: "x", state: "n" }, { oauth_transport: "popup" }),
    );
    const body = await res.text();
    expect(body).toContain("session_expired");
    expect(body).not.toContain('"error":"Unauthorized"');
  });
});
