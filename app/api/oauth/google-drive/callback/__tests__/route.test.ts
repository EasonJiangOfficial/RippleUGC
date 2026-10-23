/**
 * Security regression test for GET /api/oauth/google-drive/callback.
 *
 * Finding (Codex): the Drive OAuth callback used requireSession, but Google
 * Drive batch import is a Pro-marketed feature. A Free user could complete the
 * OAuth handshake and have Drive credentials stored. The callback must be
 * Pro-gated (requireSoftwareFeatureUser) BEFORE the token exchange / any DB write.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  requireProUserMock,
  prismaMock,
  verifyOAuthNonceMock,
  axiosPostMock,
} = vi.hoisted(() => ({
  requireProUserMock: vi.fn(),
  prismaMock: {
    campaign: { findFirst: vi.fn() },
    $queryRaw: vi.fn(), $transaction: vi.fn(),
    driveWatchFolder: { create: vi.fn(), update: vi.fn(), findMany: vi.fn() },
  },
  verifyOAuthNonceMock: vi.fn(),
  axiosPostMock: vi.fn(),
}));

vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: requireProUserMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/encrypt", () => ({ encrypt: (s: string) => `enc:${s}` }));
vi.mock("@/lib/oauth-state", () => ({ verifyOAuthNonce: verifyOAuthNonceMock }));
vi.mock("@/lib/oauth-callback", () => ({
  popupCloseOrRedirect: vi.fn(
    (_req: unknown, url: string, _provider: string, ok: boolean) =>
      NextResponse.json({ url, ok }),
  ),
  // Sentinel: a 302 to /login stands in for the real session-expired response
  // (whose transport-aware behaviour is unit-tested in oauth-callback-transport).
  // Here we only prove the callback ROUTES a 401 to it, not the 403 path.
  sessionExpiredResponse: vi.fn((_req: unknown, _platform: string, startPath: string) =>
    NextResponse.redirect(
      `http://localhost/login?callbackUrl=${encodeURIComponent(startPath)}`,
      302,
    ),
  ),
}));
vi.mock("axios", () => ({ default: { post: axiosPostMock } }));

import { GET } from "@/app/api/oauth/google-drive/callback/route";
import { sessionExpiredResponse } from "@/lib/oauth-callback";

function makeReq(): NextRequest {
  return new NextRequest(
    "http://localhost/api/oauth/google-drive/callback?code=abc&state=nonce:camp-1",
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(cb => cb(prismaMock));
  prismaMock.driveWatchFolder.findMany.mockResolvedValue([]);
  // Hermetic: the handler builds redirect URLs from these env vars.
  process.env.NEXTAUTH_URL = "http://localhost:3000";
  process.env.GOOGLE_CLIENT_ID = "test-client-id";
  process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
});

describe("GET /api/oauth/google-drive/callback — Pro gate", () => {
  it("rejects a Free user with 403 before any OAuth / DB work", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });

    const res = await GET(makeReq());
    expect(res.status).toBe(403);

    // None of the OAuth handshake / token storage runs for a Free user.
    expect(verifyOAuthNonceMock).not.toHaveBeenCalled();
    expect(axiosPostMock).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });

  it("proceeds past the gate for a Pro user", async () => {
    requireProUserMock.mockResolvedValue({ userId: "user-1", error: null });
    verifyOAuthNonceMock.mockResolvedValue(true);
    prismaMock.campaign.findFirst.mockResolvedValue({
      id: "camp-1",
      userId: "user-1",
    });
    axiosPostMock.mockResolvedValue({
      data: { access_token: "at", refresh_token: "rt", expires_in: 3600 },
    });
    prismaMock.driveWatchFolder.create.mockResolvedValue({});

    const res = await GET(makeReq());
    // Pro user gets the success redirect, and the token exchange + upsert ran.
    expect(res.status).toBe(200);
    expect(axiosPostMock).toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.create).toHaveBeenCalled();
  });
});

describe("GET /api/oauth/google-drive/callback — archived campaign", () => {
  beforeEach(() => {
    // A valid Pro user with a verified nonce — the ONLY thing that should stop
    // the handshake in these cases is that the target campaign is archived.
    requireProUserMock.mockResolvedValue({ userId: "user-1", error: null });
    verifyOAuthNonceMock.mockResolvedValue(true);
  });

  it("rejects when the target campaign is archived — token NOT bound", async () => {
    // The campaign lookup is scoped to `archivedAt: null`, so an archived
    // campaign resolves to null (no row) exactly like a non-owned one. The
    // handler must NOT exchange the OAuth code or upsert any Drive token.
    prismaMock.campaign.findFirst.mockResolvedValue(null);

    const res = await GET(makeReq());
    const body = (await res.json()) as { url: string; ok: boolean };

    expect(body.ok).toBe(false);
    expect(body.url).toContain("error=campaign_not_found");
    // No token exchange and no persistence for an archived target.
    expect(axiosPostMock).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });

  it("scopes the campaign lookup to non-archived (archivedAt: null)", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue(null);

    await GET(makeReq());

    // The fix: the lookup WHERE must include archivedAt: null so an archived
    // campaign can never be resolved as a valid token-binding target.
    expect(prismaMock.campaign.findFirst).toHaveBeenCalledWith({
      where: { id: "camp-1", userId: "user-1", archivedAt: null },
    });
  });

  it("still 403s a Free user before the campaign lookup even runs", async () => {
    // The earlier Pro-gate fix stays intact: a Free user is rejected before any
    // campaign/archive logic is reached.
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });

    const res = await GET(makeReq());

    expect(res.status).toBe(403);
    expect(prismaMock.campaign.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ *
 * Session-absent (401) — the drive popup used to `return error` (bare JSON 401)
 * on an expired session, stranding the popup. It must now degrade gracefully,
 * transport-aware. The plan-denied 403 contract above is UNCHANGED (a real
 * authz denial a Free user can't reach without a mid-flow downgrade).
 * ------------------------------------------------------------------ */
describe("GET /api/oauth/google-drive/callback — session absent (401) degrades gracefully", () => {
  function sessionAbsent() {
    return {
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  function reqWithCookie(cookie: string): NextRequest {
    return new NextRequest(
      "http://localhost/api/oauth/google-drive/callback?code=abc&state=nonce:camp-1",
      { headers: { cookie } },
    );
  }
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("session-absent (401) routes to the graceful session-expired response, NOT the bare 401", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    requireProUserMock.mockResolvedValue(sessionAbsent());
    const res = await GET(reqWithCookie("oauth_transport=redirect"));
    expect(sessionExpiredResponse).toHaveBeenCalledWith(
      expect.anything(),
      "google-drive",
      expect.stringContaining("/api/oauth/google-drive"),
    );
    // Resumes the ACTUAL Drive connect (campaignId from state + transport), not
    // a generic /campaigns landing.
    const startPath = (sessionExpiredResponse as unknown as { mock: { calls: unknown[][] } })
      .mock.calls[0][2] as string;
    expect(startPath).toContain("campaignId=camp-1");
    expect(startPath).toContain("transport=redirect");
    expect(res.status).not.toBe(401);
    // No token exchange / DB write for a session-absent request.
    expect(axiosPostMock).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
  });

  it("plan-denied (403) is UNCHANGED — a real authz denial keeps its JSON 403 (not session-expired)", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await GET(reqWithCookie("oauth_transport=redirect"));
    expect(res.status).toBe(403);
    expect(sessionExpiredResponse).not.toHaveBeenCalled();
  });
});


it("reconnects only an explicitly selected sibling folder", async () => {
  requireProUserMock.mockResolvedValue({ userId: "user-1", error: null });
  verifyOAuthNonceMock.mockResolvedValue(true);
  prismaMock.campaign.findFirst.mockResolvedValue({ id: "camp-1", userId: "user-1" });
  axiosPostMock.mockResolvedValue({ data: { access_token: "qa-access", refresh_token: "qa-refresh", expires_in: 3600 } });
  prismaMock.driveWatchFolder.findMany.mockResolvedValue([{ id: "second-folder" }]);
  const response = await GET(new NextRequest("http://localhost/api/oauth/google-drive/callback?code=abc&state=nonce:camp-1:second-folder"));
  expect((await response.json()).ok).toBe(true);
  expect(prismaMock.driveWatchFolder.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { campaignId: "camp-1", userId: "user-1", id: "second-folder" } }));
  expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "second-folder", campaignId: "camp-1", userId: "user-1" } }));
  expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
});
it("refuses a legacy ambiguous reconnect instead of rotating sibling credentials", async () => {
  requireProUserMock.mockResolvedValue({ userId: "user-1", error: null });
  verifyOAuthNonceMock.mockResolvedValue(true);
  prismaMock.campaign.findFirst.mockResolvedValue({ id: "camp-1", userId: "user-1" });
  axiosPostMock.mockResolvedValue({ data: { access_token: "qa-access", refresh_token: "qa-refresh", expires_in: 3600 } });
  prismaMock.driveWatchFolder.findMany.mockResolvedValue([{ id: "first" }, { id: "second" }]);
  const response = await GET(makeReq());
  expect((await response.json()).ok).toBe(false);
  expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  expect(prismaMock.driveWatchFolder.create).not.toHaveBeenCalled();
});

it("safely refuses a second folder while the legacy rollout index remains", async () => {
  requireProUserMock.mockResolvedValue({ userId: "user-1", error: null });
  verifyOAuthNonceMock.mockResolvedValue(true);
  prismaMock.campaign.findFirst.mockResolvedValue({ id: "camp-1", userId: "user-1" });
  axiosPostMock.mockResolvedValue({ data: { access_token: "qa-token", expires_in: 3600 } });
  prismaMock.driveWatchFolder.create.mockRejectedValueOnce({ code: "P2002", meta: { target: ["campaignId"] } });
  const response = await GET(new NextRequest("http://localhost/api/oauth/google-drive/callback?code=abc&state=nonce:camp-1:new"));
  const body = await response.json();
  expect(body.ok).toBe(false);
  expect(decodeURIComponent(body.url)).toContain("after the account-set rollout finishes");
  expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
});
