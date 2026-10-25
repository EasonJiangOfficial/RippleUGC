import { beforeEach, describe, expect, it, vi } from "vitest";
// A presigned S3 URL is a bearer credential. The journal is the one writer of
// SwelloOperation.requestBody (SCHEDULE and PATCH); this spies on every write
// it makes and proves no X-Amz- string ever reaches the database.
const f = vi.hoisted(() => ({ rows: [] as any[], writes: [] as unknown[], touched: vi.fn() }));
const mapping = { id: "map", creatorMappingId: "cm", connectedAccountId: "acct", remoteAccountId: 287, platform: "INSTAGRAM", schedulable: true,
  creatorMapping: { campaignId: "camp", revokedAt: null, creatorUserId: "user", campaign: { userId: "user", archivedAt: null, fulfilment: "BOOSTED" }, creator: { role: "CREATOR" } },
  connectedAccount: { disconnectedAt: null, userId: "user", campaignId: "camp", provider: "PARTNER", accessToken: "", providerAccountId: "287", platformUserId: "partner:swello:287", platform: "INSTAGRAM" } };
const write = (kind: string) => async (args: unknown) => { f.writes.push({ kind, args }); return { id: "new", ...(args as { data?: object }).data }; };
const tx = {
  $queryRaw: vi.fn(async () => { f.touched(); return []; }), $executeRaw: vi.fn(async () => { f.touched(); return 0; }),
  swelloAccountMapping: { findUnique: async () => { f.touched(); return mapping; } },
  scheduledPost: { findUnique: async () => ({ userId: "user", campaignId: "camp" }) },
  swelloOperation: {
    findUnique: async () => null, findMany: async () => f.rows,
    create: write("create"), update: write("update"), updateMany: write("updateMany"), upsert: write("upsert"),
  },
};
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: (t: unknown) => unknown) => fn(tx) } }));
import { prepareSwelloOperationInTx } from "../operation-journal";
import { buildAuthorizedSwelloScheduleBody } from "../authorization";
import { signSwelloMediaForSend, swelloBodyCarriesSignedUrl, swelloStoredMediaUrl, SWELLO_MEDIA_LIFETIME_SECONDS } from "../media-url";

// The exact shape createSignedDownloadUrl returns (synthetic values).
const PRESIGNED = "https://ripple-media.s3.us-east-1.amazonaws.com/videos/owner/final%20cut.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD&X-Amz-Credential=AKIAEXAMPLEEXAMPLE00%2F20261025%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261025T120000Z&X-Amz-Expires=3600&X-Amz-Signature=deadbeef&X-Amz-SignedHeaders=host&x-id=GetObject";
const OBJECT = "https://ripple-media.s3.us-east-1.amazonaws.com/videos/owner/final%20cut.mp4";
const target = { targetId: "t", connectedAccountId: "acct", accountMappingId: "map", remoteAccountId: 287, platform: "INSTAGRAM" } as never;
const input = (requestBody: Record<string, unknown>, over: Record<string, unknown> = {}) => ({ userId: "user", scheduledPostId: "post", accountMappingId: "map", action: "SCHEDULE" as const, revision: 1, requestBody: requestBody as never, ...over });
const persisted = () => JSON.stringify(f.writes);
beforeEach(() => { vi.clearAllMocks(); f.rows = []; f.writes = []; });

describe("the stored media URL", () => {
  it("keeps scheme, host and path; drops every credential", () => {
    expect(swelloStoredMediaUrl(PRESIGNED)).toBe(OBJECT);
    expect(swelloStoredMediaUrl(PRESIGNED)).not.toMatch(/X-Amz-|AKIA|Signature|\?/i);
  });
  it.each(["http://ripple-media.s3.amazonaws.com/v.mp4", "https://user:pass@ripple-media.s3.amazonaws.com/v.mp4", "not a url"])("refuses %s", value => {
    expect(() => swelloStoredMediaUrl(value)).toThrow();
  });
  it("finds a signed credential in any *_url field, nested or not", () => {
    expect(swelloBodyCarriesSignedUrl({ video_url: PRESIGNED })).toBe(true);
    expect(swelloBodyCarriesSignedUrl({ patch: { sound_url: "https://cdn.example.invalid/s.mp3?Expires=1&Signature=x&Key-Pair-Id=K" } })).toBe(true);
    expect(swelloBodyCarriesSignedUrl({ video_url: OBJECT, sound_url: "https://www.tiktok.com/music/x-1?lang=en" })).toBe(false);
  });
});

describe("no presigned URL is ever journaled", () => {
  it("the producer's body (built from a fresh presigned URL) is written with the object URL only", async () => {
    const body = buildAuthorizedSwelloScheduleBody({ caption: "caption", scheduledAt: "2026-10-27T15:00:00.000Z" }, target, swelloStoredMediaUrl(PRESIGNED));
    await prepareSwelloOperationInTx(tx as never, input(body));
    expect(f.writes).toHaveLength(1);
    expect((f.writes[0] as { args: { data: { requestBody: { video_url: string } } } }).args.data.requestBody.video_url).toBe(OBJECT);
    expect(persisted()).not.toMatch(/X-Amz-|AKIA|Signature=/i);
  });
  it("a body that still holds a presigned video_url is refused before any lock, read or write", async () => {
    await expect(prepareSwelloOperationInTx(tx as never, input({ accounts: [287], caption: "c", scheduled_for: "2026-10-27T15:00:00.000Z", video_url: PRESIGNED }))).rejects.toMatchObject({ reason: "INVALID_INPUT" });
    expect(f.writes).toEqual([]);
    expect(f.touched).not.toHaveBeenCalled();
  });
  it("a PATCH carrying a signed sound_url is refused the same way", async () => {
    await expect(prepareSwelloOperationInTx(tx as never, input({ patch: { sound_url: `${OBJECT}?X-Amz-Signature=deadbeef` }, scheduleOperationId: "s1" }, { action: "PATCH" }))).rejects.toMatchObject({ reason: "INVALID_INPUT" });
    expect(f.writes).toEqual([]);
  });
});

describe("a send signs the stamped storage path afresh", () => {
  it("signs the given path for one hour and returns the signed URL", async () => {
    const sign = vi.fn(async () => PRESIGNED);
    expect(await signSwelloMediaForSend("videos/owner/final cut.mp4", sign)).toBe(PRESIGNED);
    expect(sign).toHaveBeenCalledWith("videos/owner/final cut.mp4", SWELLO_MEDIA_LIFETIME_SECONDS);
  });
  it.each([undefined, "", 7])("never signs without a stamped path (%s)", async path => {
    const sign = vi.fn(async () => PRESIGNED);
    await expect(signSwelloMediaForSend(path, sign)).rejects.toThrow();
    expect(sign).not.toHaveBeenCalled();
  });
  it("refuses a signer that returns a non-https URL", async () => {
    await expect(signSwelloMediaForSend("k", async () => "http://ripple-media.s3.amazonaws.com/k?X-Amz-Signature=x")).rejects.toThrow();
  });
});
