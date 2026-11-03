/**
 * GET /api/accounts/[id]/tiktok-creator-info for a tracking-only TikTok
 * (provider PUBLIC_HANDLE, added by username): a tracking-only answer, never
 * "please reconnect", and never a call to TikTok.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { PUBLIC_HANDLE_PROVIDER, TRACKING_ONLY_CODE } from "@/lib/connected-account/rails";

const mocks = vi.hoisted(() => ({
  axiosPost: vi.fn(),
  decrypt: vi.fn((v: string) => v),
  refreshAccountToken: vi.fn(),
  findFirst: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ userId: "student", error: null }),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { connectedAccount: { findFirst: (...a: unknown[]) => mocks.findFirst(...a), findUnique: vi.fn() } },
}));
vi.mock("@/lib/encrypt", () => ({ decrypt: (v: string) => mocks.decrypt(v) }));
vi.mock("@/lib/token-refresh", () => ({
  refreshAccountToken: (a: unknown) => mocks.refreshAccountToken(a),
}));
vi.mock("axios", () => ({
  default: { post: (...a: unknown[]) => mocks.axiosPost(...a) },
  isAxiosError: () => false,
}));

import { GET } from "@/app/api/accounts/[id]/tiktok-creator-info/route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findFirst.mockResolvedValue({
    id: "acc-tt",
    userId: "student",
    platform: "TIKTOK",
    provider: PUBLIC_HANDLE_PROVIDER,
    username: "maya.posts",
    accessToken: "",
    tokenExpiresAt: null,
    campaignId: "deal-1",
  });
});

describe("a tracking-only TikTok", () => {
  it("answers tracking-only, with the log-in sentence", async () => {
    const res = await GET(new NextRequest("http://localhost/api/accounts/acc-tt/tiktok-creator-info"), {
      params: Promise.resolve({ id: "acc-tt" }),
    });
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body).toEqual({
      error: "@maya.posts is tracking only. Log in to this account on the Accounts page to post from Ripple.",
      code: TRACKING_ONLY_CODE,
      trackingOnly: true,
    });
    expect(JSON.stringify(body).toLowerCase()).not.toContain("reconnect");
  });

  it("never reaches TikTok, decrypts, or refreshes", async () => {
    await GET(new NextRequest("http://localhost/api/accounts/acc-tt/tiktok-creator-info"), {
      params: Promise.resolve({ id: "acc-tt" }),
    });
    expect(mocks.axiosPost).not.toHaveBeenCalled();
    expect(mocks.decrypt).not.toHaveBeenCalled();
    expect(mocks.refreshAccountToken).not.toHaveBeenCalled();
  });
});
