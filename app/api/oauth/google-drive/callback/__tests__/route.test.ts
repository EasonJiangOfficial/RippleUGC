/**
 * Security regression test for GET /api/oauth/google-drive/callback.
 *
 * Finding (Codex): the Drive OAuth callback used requireSession, but Google
 * Drive batch import is a Pro-marketed feature. A Free user could complete the
 * OAuth handshake and have Drive credentials stored. The callback must be
 * Pro-gated (requireProUser) BEFORE the token exchange / any DB write.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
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
    driveWatchFolder: { upsert: vi.fn() },
  },
  verifyOAuthNonceMock: vi.fn(),
  axiosPostMock: vi.fn(),
}));

vi.mock("@/lib/plan", () => ({ requireProUser: requireProUserMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/encrypt", () => ({ encrypt: (s: string) => `enc:${s}` }));
vi.mock("@/lib/oauth-state", () => ({ verifyOAuthNonce: verifyOAuthNonceMock }));
vi.mock("@/lib/oauth-callback", () => ({
  popupCloseOrRedirect: vi.fn(
    (_req: unknown, url: string, _provider: string, ok: boolean) =>
      NextResponse.json({ url, ok }),
  ),
}));
vi.mock("axios", () => ({ default: { post: axiosPostMock } }));

import { GET } from "@/app/api/oauth/google-drive/callback/route";

function makeReq(): NextRequest {
  return new NextRequest(
    "http://localhost/api/oauth/google-drive/callback?code=abc&state=nonce:camp-1",
  );
}

beforeEach(() => {
  vi.clearAllMocks();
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
    expect(prismaMock.driveWatchFolder.upsert).not.toHaveBeenCalled();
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
    prismaMock.driveWatchFolder.upsert.mockResolvedValue({});

    const res = await GET(makeReq());
    // Pro user gets the success redirect, and the token exchange + upsert ran.
    expect(res.status).toBe(200);
    expect(axiosPostMock).toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.upsert).toHaveBeenCalled();
  });
});
