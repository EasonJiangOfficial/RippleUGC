/**
 * Regression test for GET /api/oauth/post-for-me/callback.
 *
 * The callback signals the opener (postMessage + localStorage "oauth_signal")
 * with a platform value. It MUST send the canonical platform slug
 * (instagram / tiktok / youtube) — NOT the provider name "post-for-me".
 *
 * Bug history: it hardcoded "post-for-me", which the opener's
 * normalisePlatform() resolves to null → runConnectPolling() no-ops on its
 * platform guard → the "Connecting account…" spinner hangs forever and the
 * campaign never refetches. This locks the contract so it can't regress.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockCampaignFindFirst = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a) },
  },
}));

const mockReadPfmReturnCookie = vi.fn();
vi.mock("@/lib/oauth-pfm-return", () => ({
  readPfmReturnCookie: (...a: unknown[]) => mockReadPfmReturnCookie(...a),
}));

const mockReconcile = vi.fn();
vi.mock("@/lib/providers/pfm-reconcile", () => ({
  reconcilePfmAccounts: (...a: unknown[]) => mockReconcile(...a),
}));

import { GET } from "@/app/api/oauth/post-for-me/callback/route";

const ORIGINAL_NEXTAUTH_URL = process.env.NEXTAUTH_URL;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_URL = "https://app.example.com";
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockCampaignFindFirst.mockResolvedValue({ id: "c1" });
  mockReconcile.mockResolvedValue(undefined);
});

afterEach(() => {
  process.env.NEXTAUTH_URL = ORIGINAL_NEXTAUTH_URL;
});

async function invoke(): Promise<string> {
  const req = new NextRequest("https://app.example.com/api/oauth/post-for-me/callback");
  const res = await GET(req);
  return await res.text();
}

describe("post-for-me/callback platform signal", () => {
  it.each([
    ["INSTAGRAM", "instagram"],
    ["TIKTOK", "tiktok"],
    ["YOUTUBE", "youtube"],
    ["FACEBOOK", "facebook"],
  ])("signals the canonical slug for %s (not 'post-for-me')", async (cookiePlatform, slug) => {
    mockReadPfmReturnCookie.mockReturnValue({ platform: cookiePlatform, campaignId: "c1" });
    const body = await invoke();
    // The opener payload must carry the resolvable slug…
    expect(body).toContain(`"platform":"${slug}"`);
    // …and never the provider name (which normalisePlatform() rejects).
    expect(body).not.toContain('"platform":"post-for-me"');
  });

  it("signals success=true on the happy path", async () => {
    mockReadPfmReturnCookie.mockReturnValue({ platform: "INSTAGRAM", campaignId: "c1" });
    const body = await invoke();
    expect(body).toContain('"success":true');
  });
});
