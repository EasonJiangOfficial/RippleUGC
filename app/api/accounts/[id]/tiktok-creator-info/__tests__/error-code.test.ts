/**
 * GET /api/accounts/[id]/tiktok-creator-info carries TikTok's own error code
 * (`tiktokErrorCode`) on BOTH error paths. TikTok answers a dead token with an
 * HTTP 401 (`access_token_invalid`), which axios throws, so the code must ride
 * the thrown path too, or callers (the MCP) cannot tell "reconnect" apart from
 * "TikTok is down".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({ axiosPost: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: "u1", error: null }) }));
vi.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findFirst: (...a: unknown[]) => m.findFirst(...a), findUnique: (...a: unknown[]) => m.findUnique(...a) } } }));
vi.mock("@/lib/encrypt", () => ({ decrypt: (v: string) => v }));
vi.mock("@/lib/token-refresh", () => ({ refreshAccountToken: vi.fn() }));
vi.mock("axios", () => ({
  default: { post: (...a: unknown[]) => m.axiosPost(...a) },
  isAxiosError: (e: unknown) => typeof e === "object" && e !== null && "isAxiosError" in e,
}));

import { GET } from "@/app/api/accounts/[id]/tiktok-creator-info/route";

const call = () => GET(new NextRequest("http://localhost/api/accounts/acc/tiktok-creator-info"), { params: Promise.resolve({ id: "acc" }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.findFirst.mockResolvedValue({ id: "acc", userId: "u1", platform: "TIKTOK", provider: "TIKTOK_DIRECT", username: "maya", accessToken: "tok", tokenExpiresAt: null, campaignId: null });
  m.findUnique.mockResolvedValue({ accessToken: "tok" });
});

describe("tiktokErrorCode", () => {
  it("rides a thrown HTTP 401 from TikTok", async () => {
    m.axiosPost.mockRejectedValue({ isAxiosError: true, message: "Request failed", response: { status: 401, data: { error: { code: "access_token_invalid", message: "The access token is invalid" } } } });
    const res = await call();
    expect(res.status).toBe(502);
    expect((await res.json()).tiktokErrorCode).toBe("access_token_invalid");
  });
  it("rides a 200 answer that carries an error", async () => {
    m.axiosPost.mockResolvedValue({ data: { error: { code: "scope_not_authorized", message: "no scope", log_id: "x" } } });
    expect((await (await call()).json()).tiktokErrorCode).toBe("scope_not_authorized");
  });
  it("is absent when the failure has no TikTok code", async () => {
    m.axiosPost.mockRejectedValue({ isAxiosError: true, message: "timeout of 10000ms exceeded" });
    expect(await (await call()).json()).not.toHaveProperty("tiktokErrorCode");
  });
});
