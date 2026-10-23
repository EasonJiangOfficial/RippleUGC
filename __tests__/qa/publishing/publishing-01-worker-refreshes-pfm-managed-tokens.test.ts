/**
 * publishing-01 — the publish worker refreshes tokens on POST_FOR_ME accounts.
 *
 * Black-box repro (lane `publishing`, WORKER_ROLES=publish): the seeded PFM
 * TikTok account carries `tokenExpiresAt` one day in the past and no
 * refreshToken (production's shape after a direct→PFM migration or a stale
 * column). A post to it FAILS before any provider call:
 *   WARN  Token expired for @qa_publishing_tiktok — attempting refresh...
 *   ERROR Token refresh failed for @qa_publishing_tiktok: No refresh token for
 *         TikTok account qa-account-publishing-tiktok-0 — reconnect your account
 * and the FACEBOOK PFM account with a past expiry is dispatched to the
 * INSTAGRAM refresh flow (lib/token-refresh.ts bare `else`):
 *   ERROR Token refresh failed for @qa_publishing_facebook: Legacy decrypt
 *         failed — empty result — reconnect your account
 * The creator is told to reconnect an account Post-for-Me refreshes itself.
 *
 * worker/index.ts:1153 gates the refresh on `tokenExpiresAt < now` only;
 * `refreshAccountToken` has no aggregator guard, while `ensureFreshAccountToken`
 * (the sync path) does (`holdsPlaceholderToken`). Both assertions below are the
 * invariant the sync path already enforces: a placeholder-token provider is
 * never refreshed here.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: { connectedAccount: { update: vi.fn(async () => ({})) } },
}));
vi.mock("@/lib/encrypt", () => ({
  encrypt: (s: string) => `enc:${s}`,
  decrypt: (s: string) => s.replace(/^enc:/, ""),
}));
const axiosPost = vi.hoisted(() => vi.fn());
vi.mock("axios", () => ({ default: { post: (...a: unknown[]) => axiosPost(...a) } }));

import { refreshAccountToken } from "@/lib/token-refresh";

function pfmAccount(platform: "TIKTOK" | "FACEBOOK" | "YOUTUBE") {
  return {
    id: `acc-${platform.toLowerCase()}`,
    userId: "u1",
    platform,
    provider: "POST_FOR_ME",
    providerAccountId: "sa_qa_1",
    platformUserId: "pu_1",
    username: `qa_${platform.toLowerCase()}`,
    accessToken: "qa-invalid-token",
    refreshToken: null,
    tokenExpiresAt: new Date(Date.now() - 86_400_000),
    disconnectedAt: null,
    needsReauthAt: null,
  } as never;
}

describe("publishing-01: a POST_FOR_ME account must never be refreshed by Ripple", () => {
  it("TikTok on PFM with a stale tokenExpiresAt is a no-op, not 'No refresh token'", async () => {
    await expect(refreshAccountToken(pfmAccount("TIKTOK"))).resolves.toBeUndefined();
    expect(axiosPost).not.toHaveBeenCalled();
  });

  it("FACEBOOK on PFM is not dispatched to the Instagram refresh flow", async () => {
    axiosPost.mockRejectedValueOnce(new Error("graph.facebook.com refused"));
    await expect(refreshAccountToken(pfmAccount("FACEBOOK"))).resolves.toBeUndefined();
    expect(axiosPost).not.toHaveBeenCalled();
  });
});
