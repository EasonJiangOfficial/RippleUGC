/**
 * GET /api/accounts/[id]/tiktok-creator-info — aggregator accounts must never
 * reach TikTok.
 *
 * The bug: POST_FOR_ME and OUTSTAND hold the real TikTok credential; our
 * `ConnectedAccount.accessToken` is an encrypted PLACEHOLDER
 * (`encrypt("outstand:<providerAccountId>")`). It DECRYPTS FINE, so no
 * try/catch fires — the literal string went out as a Bearer token and TikTok
 * answered "The access token is invalid or not found in the request." for every
 * Outstand account, forever. The route carved out POST_FOR_ME only.
 *
 * These assert the BEHAVIOUR (no outbound call, synthetic payload, per-provider
 * privacy options), complementing the source scan in
 * __tests__/placeholder-token-providers.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  axiosPost: vi.fn(),
  decrypt: vi.fn((v: string) => v),
  refreshAccountToken: vi.fn(),
  prisma: {
    connectedAccount: { findFirst: vi.fn(), findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/encrypt", () => ({ decrypt: (v: string) => mocks.decrypt(v) }));
vi.mock("@/lib/token-refresh", () => ({
  refreshAccountToken: (a: unknown) => mocks.refreshAccountToken(a),
}));
vi.mock("axios", () => ({
  default: { post: (...a: unknown[]) => mocks.axiosPost(...a) },
  isAxiosError: () => false,
}));

import { GET } from "@/app/api/accounts/[id]/tiktok-creator-info/route";

interface AccountOverrides {
  readonly provider?: string;
  readonly displayName?: string | null;
  readonly profilePictureUrl?: string | null;
  readonly tokenExpiresAt?: Date | null;
}

function account(over: AccountOverrides = {}) {
  return {
    id: "acc1",
    userId: "u1",
    platform: "TIKTOK",
    provider: "TIKTOK_DIRECT",
    username: "writingwitheason",
    displayName: "Eason",
    profilePictureUrl: "https://cdn/pic.jpg",
    // What an aggregator callback actually stores: a marker, not a token.
    accessToken: "outstand:12345",
    tokenExpiresAt: null,
    ...over,
  };
}

function call() {
  return GET(new NextRequest("http://localhost/api/accounts/acc1/tiktok-creator-info"), {
    params: Promise.resolve({ id: "acc1" }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: "u1", error: null });
  mocks.prisma.connectedAccount.findUnique.mockResolvedValue({
    accessToken: "outstand:12345",
  });
  // What TikTok really answers for a placeholder Bearer token.
  mocks.axiosPost.mockResolvedValue({
    data: {
      error: {
        code: "access_token_invalid",
        message: "The access token is invalid or not found in the request.",
        log_id: "l1",
      },
    },
  });
});

describe("aggregator accounts get a synthetic payload, never a TikTok call", () => {
  it("answers 200 for OUTSTAND without putting the placeholder on the wire", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(
      account({ provider: "OUTSTAND" }),
    );

    const res = await call();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(mocks.axiosPost).not.toHaveBeenCalled();
    expect(mocks.decrypt).not.toHaveBeenCalled();
    expect(body.error).toBeUndefined();
    expect(body.creatorUsername).toBe("writingwitheason");
  });

  it("offers OUTSTAND only PUBLIC_TO_EVERYONE — never a privacy level it drops", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(
      account({ provider: "OUTSTAND" }),
    );

    const body = await (await call()).json();

    // Outstand's create-post body carries caption + media only. Offering
    // SELF_ONLY would publish a private video publicly.
    expect(body.privacyLevelOptions).toEqual(["PUBLIC_TO_EVERYONE"]);
    expect(body.privacyLevelOptions).not.toContain("SELF_ONLY");
  });

  it("keeps POST_FOR_ME's two levels — the table is per provider, not one list", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(
      account({ provider: "POST_FOR_ME" }),
    );
    const pfm = await (await call()).json();

    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(
      account({ provider: "OUTSTAND" }),
    );
    const outstand = await (await call()).json();

    expect(pfm.privacyLevelOptions).toEqual(["PUBLIC_TO_EVERYONE", "SELF_ONLY"]);
    expect(outstand.privacyLevelOptions).toEqual(["PUBLIC_TO_EVERYONE"]);
  });

  it("falls back to the username when an OUTSTAND row has no displayName or avatar", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(
      account({ provider: "OUTSTAND", displayName: null, profilePictureUrl: null }),
    );

    const body = await (await call()).json();

    expect(body.creatorNickname).toBe("writingwitheason");
    expect(body.creatorAvatarUrl).toBeNull();
    expect(mocks.axiosPost).not.toHaveBeenCalled();
  });

  it("does not try to refresh an expired-looking OUTSTAND row", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(
      account({ provider: "OUTSTAND", tokenExpiresAt: new Date(Date.now() - 60_000) }),
    );

    const res = await call();

    expect(res.status).toBe(200);
    expect(mocks.refreshAccountToken).not.toHaveBeenCalled();
    expect(mocks.axiosPost).not.toHaveBeenCalled();
  });
});
