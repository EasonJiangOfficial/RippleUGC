import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "../route";

const mocks = vi.hoisted(() => ({
  session: vi.fn(), acting: vi.fn(), actor: vi.fn(), get: vi.fn(), video: vi.fn(), accounts: vi.fn(), campaign: vi.fn(), sign: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: mocks.acting }));
vi.mock("@/lib/mcp/actor", () => ({ currentMcpActor: mocks.actor }));
vi.mock("@/lib/rate-limit", () => ({ sharedRedis: () => ({ get: mocks.get }) }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: mocks.sign }));
vi.mock("@/lib/prisma", () => ({
  prisma: { video: { findFirst: mocks.video }, connectedAccount: { findMany: mocks.accounts }, campaign: { findFirst: mocks.campaign } },
}));

const id = "a".repeat(64);
const draft = {
  videoId: "video-1", campaignId: "deal-1", accountIds: ["account-1"],
  scheduledAt: "2026-11-20T15:00:00.000Z", caption: "caption", hashtags: "#tag", firstComment: "comment",
};
const video = { id: "video-1", filename: "test.mp4", durationSec: 12 };
const storagePath = "uploads/private.mp4";
const previewUrl = "https://storage.example/signed?signature=opaque";
const accounts = [{ id: "account-1", username: "test", platform: "TIKTOK", displayName: null }];
const request = (review: string | null = id) => GET(new NextRequest(
  `https://ripple.example/api/posts/mcp-review${review === null ? "" : `?review=${review}`}`,
));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ userId: "owner", actingAsTarget: false, error: null });
  mocks.acting.mockResolvedValue({ impersonating: false, error: null });
  mocks.get.mockResolvedValue(JSON.stringify({ userId: "owner", draft }));
  mocks.video.mockResolvedValue({ ...video, storagePath });
  mocks.sign.mockResolvedValue(previewUrl);
  mocks.campaign.mockResolvedValue({ defaultHashtags: "#campaign" });
  mocks.accounts.mockResolvedValue(accounts);
});

describe("GET /api/posts/mcp-review", () => {
  it("returns only the owner's prepared fields and live safe projections", async () => {
    const res = await request();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const { videoId, ...settings } = draft;
    expect(await res.json()).toEqual({ id, video: { ...video, previewUrl }, accounts, campaignDefaultHashtags: "#campaign", ...settings });
    expect(mocks.sign).toHaveBeenCalledWith(storagePath, 1800);
    expect(mocks.campaign).toHaveBeenCalledWith({
      where: { id: draft.campaignId, userId: "owner", archivedAt: null },
      select: { defaultHashtags: true },
    });
    expect(mocks.video).toHaveBeenCalledWith({
      where: { id: videoId, userId: "owner", clipsDeletedAt: null },
      select: { id: true, filename: true, durationSec: true, storagePath: true },
    });
    expect(mocks.accounts).toHaveBeenCalledWith({
      where: { id: { in: draft.accountIds }, userId: "owner", disconnectedAt: null, campaignId: draft.campaignId },
      select: { id: true, platform: true, username: true, displayName: true },
    });
  });

  it.each([null, "", "short", "Z".repeat(64)])("refuses malformed ids before Redis: %j", async review => {
    const res = await request(review);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it("uses the same refusal for expired and other users' links", async () => {
    mocks.get.mockResolvedValueOnce(null);
    const expired = await request();
    mocks.session.mockResolvedValue({ userId: "stranger", actingAsTarget: false, error: null });
    const foreign = await request();
    expect([expired.status, foreign.status]).toEqual([404, 404]);
    expect(await expired.json()).toEqual(await foreign.json());
    expect(mocks.video).not.toHaveBeenCalled();
    expect(mocks.accounts).not.toHaveBeenCalled();
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it("rejects missing clips or a disconnected or moved account", async () => {
    mocks.video.mockResolvedValueOnce(null);
    expect((await request()).status).toBe(404);
    mocks.accounts.mockResolvedValueOnce([]);
    expect((await request()).status).toBe(404);
    mocks.campaign.mockResolvedValueOnce(null);
    expect((await request()).status).toBe(404);
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it("supports a review without campaign hashtags or campaign lookup", async () => {
    mocks.get.mockResolvedValue(JSON.stringify({ userId: "owner", draft: { ...draft, campaignId: null } }));
    const result = await request();
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ campaignDefaultHashtags: null });
    expect(mocks.campaign).not.toHaveBeenCalled();
  });

  it("requires a browser session and denies both impersonation lanes before Redis", async () => {
    mocks.session.mockResolvedValueOnce({ userId: null, error: new Response(null, { status: 401 }) });
    expect((await request()).status).toBe(401);
    mocks.actor.mockReturnValueOnce({ userId: "owner" });
    expect((await request()).status).toBe(401);
    mocks.session.mockResolvedValueOnce({ userId: "owner", actingAsTarget: true, error: null });
    expect((await request()).status).toBe(403);
    mocks.acting.mockResolvedValueOnce({ impersonating: true, error: null });
    expect((await request()).status).toBe(403);
    expect(mocks.get).not.toHaveBeenCalled();
  });
});
