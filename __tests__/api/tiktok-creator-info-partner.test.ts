/**
 * GET /api/accounts/[id]/tiktok-creator-info — a PARTNER (boosted) handle must
 * get a usable payload, never "please reconnect".
 *
 * ── The bug, as the owner hit it ────────────────────────────────────────────
 * On the Boosted tab of the composer, Advanced settings painted a red panel:
 *
 *   TikTok settings unavailable for @easonjiangabc
 *   Account is not authenticated, please reconnect.
 *
 * `provider: "PARTNER"` is an admin-set boosted handle
 * (lib/connected-account/rails.ts#PARTNER_PROVIDER). It stores
 * `accessToken: ""` — NOT a placeholder marker, nothing at all — so it is
 * absent from PLACEHOLDER_TOKEN_PROVIDERS and fell straight past the
 * aggregator branch into the `!account.accessToken` 400.
 *
 * That advice is impossible to follow: the creator does not own the account
 * and can never OAuth it, so no amount of reconnecting will ever produce a
 * token. PARTNER is a THIRD case, not a variant of the other two.
 *
 * ── Why the FULL privacy set ────────────────────────────────────────────────
 * An aggregator gets a RESTRICTED list because its API silently drops levels
 * it cannot map, which would publish PUBLICLY a video marked SELF_ONLY. A
 * partner opens the TikTok app and posts by hand, so every level TikTok offers
 * can be honoured and nothing is mapped through an API at all.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { PARTNER_PROVIDER } from "@/lib/connected-account/rails";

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
  readonly accessToken?: string;
}

/** Exactly the shape of the boosted row on the owner's local database:
 *  provider=PARTNER, no token at all, attached to a campaign. */
function partnerAccount(over: AccountOverrides = {}) {
  return {
    id: "acc1",
    userId: "u1",
    platform: "TIKTOK",
    provider: PARTNER_PROVIDER,
    username: "easonjiangabc",
    displayName: "Eason",
    profilePictureUrl: "https://cdn/pic.jpg",
    accessToken: "",
    tokenExpiresAt: null,
    ...over,
  };
}

function call() {
  return GET(
    new NextRequest("http://localhost/api/accounts/acc1/tiktok-creator-info"),
    { params: Promise.resolve({ id: "acc1" }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: "u1", error: null });
  mocks.prisma.connectedAccount.findUnique.mockResolvedValue({ accessToken: "" });
});

describe("a PARTNER handle gets a usable payload, not a 400", () => {
  it("answers 200 with the stored profile instead of asking for a reconnect", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(partnerAccount());

    const res = await call();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.error).toBeUndefined();
    expect(body.creatorUsername).toBe("easonjiangabc");
    expect(body.creatorNickname).toBe("Eason");
    expect(body.creatorAvatarUrl).toBe("https://cdn/pic.jpg");
  });

  it("never reaches TikTok and never decrypts the empty token", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(partnerAccount());

    await call();

    expect(mocks.axiosPost).not.toHaveBeenCalled();
    expect(mocks.decrypt).not.toHaveBeenCalled();
    expect(mocks.refreshAccountToken).not.toHaveBeenCalled();
  });

  it("falls back to the username when the row has no displayName or avatar", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(
      partnerAccount({ displayName: null, profilePictureUrl: null }),
    );

    const body = await (await call()).json();

    expect(body.creatorNickname).toBe("easonjiangabc");
    expect(body.creatorAvatarUrl).toBeNull();
  });

  it("says nothing about reconnecting anywhere in the response", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(partnerAccount());

    const raw = await (await call()).text();

    // TikTokPostSettings renders `body.error` verbatim into its red panel, so
    // a "reconnect" anywhere in this payload becomes impossible advice on
    // screen. Whole-body scan, not just `.error` — any future field carrying
    // that word is the same defect.
    expect(raw.toLowerCase()).not.toContain("reconnect");
    expect(raw.toLowerCase()).not.toContain("not authenticated");
  });
});

describe("PARTNER gets the FULL privacy set, an aggregator does not", () => {
  it("offers all four TikTok levels for a PARTNER handle", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(partnerAccount());

    const body = await (await call()).json();

    expect(body.privacyLevelOptions).toEqual([
      "PUBLIC_TO_EVERYONE",
      "MUTUAL_FOLLOW_FRIENDS",
      "FOLLOWER_OF_CREATOR",
      "SELF_ONLY",
    ]);
    // All three interactions stay available: a human picks them in the app.
    expect(body.commentDisabled).toBe(false);
    expect(body.duetDisabled).toBe(false);
    expect(body.stitchDisabled).toBe(false);
  });

  it("keeps POST_FOR_ME restricted — the partner set must not leak onto an aggregator", async () => {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(
      partnerAccount({ provider: "POST_FOR_ME", accessToken: "post_for_me:1" }),
    );

    const body = await (await call()).json();

    expect(body.privacyLevelOptions).toEqual(["PUBLIC_TO_EVERYONE", "SELF_ONLY"]);
    expect(body.privacyLevelOptions).not.toContain("MUTUAL_FOLLOW_FRIENDS");
    expect(body.privacyLevelOptions).not.toContain("FOLLOWER_OF_CREATOR");
  });

  it("still 400s a DIRECT row that genuinely lost its token — the fix is narrow", async () => {
    // A TIKTOK_DIRECT account with no token IS a real reconnect: the creator
    // owns it and OAuth can fix it. Widening the branch past PARTNER would
    // have hidden that.
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(
      partnerAccount({ provider: "TIKTOK_DIRECT" }),
    );

    const res = await call();

    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("reconnect");
  });
});
