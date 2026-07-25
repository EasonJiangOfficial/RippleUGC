/**
 * Mutation-style unit tests for `buildGroupPlan` — the pure survivor-
 * selection + salvage core of scripts/dedupe-public-creator-videos.ts.
 *
 * Focus of this file: the `thumbnailDeadAt` liveness-wins salvage rule
 * (+ its 3 companion fields — thumbnailDeadReason, thumbnailDeadConfirmedCount,
 * thumbnailDeadLastAttemptAt), ported from scripts/dedupe-trend-videos.ts
 * (#1066), which added the identical rule for TrendVideo's copy of the same
 * column quartet and flagged this script's original omission of it as a gap.
 * The rest of the salvage rules (unchanged by the port) are covered too, so
 * this file also serves as the first-ever regression net for the pure
 * planning function — no test existed for it before this rule was ported in,
 * since the original script never separated planning from I/O.
 *
 * No database is touched: `buildGroupPlan` is pure (no I/O). Importing the
 * module does import `@/lib/prisma` transitively (the module's top-level
 * `import { prisma } from "@/lib/prisma"`), but `buildGroupPlan` itself never
 * calls it.
 */
import { describe, it, expect } from "vitest";
import { buildGroupPlan, type Row } from "../dedupe-public-creator-videos";

let seq = 0;
/** Build a synthetic PublicCreatorVideo row with sane defaults; override per test. */
function makeRow(overrides: Partial<Row> = {}): Row {
  seq++;
  return {
    id: `row-${seq}`,
    creatorId: "creator-1",
    platformVideoId: `9999999999999999${seq}`,
    postUrl: "https://www.instagram.com/p/SHORTCODE1/",
    caption: null,
    thumbnailUrl: null,
    thumbnailMirroredAt: null,
    thumbnailDeadAt: null,
    thumbnailDeadReason: null,
    thumbnailDeadConfirmedCount: 0,
    thumbnailDeadLastAttemptAt: null,
    mediaUrl: null,
    mirroredVideoKey: null,
    mirroredVideoAt: null,
    videoMirrorAttemptedAt: null,
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date("2026-01-01T00:00:00Z"),
    transcript: null,
    hook: null,
    format: null,
    enrichedAt: null,
    asrDeferredUntil: null,
    unEnrichable: false,
    unEnrichableReason: null,
    unEnrichableCheckedAt: null,
    lastMetricSyncAt: null,
    retiredAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  } as Row;
}

// A real IG shortcode whose canonical (BigInt-decoded) pk we can assert
// against — matches the fixture used in dedupe-trend-videos-plan.test.ts.
const SHORTCODE = "DWqK-lrgOge";
const CANONICAL_ID = "3866951511581976606";

describe("buildGroupPlan — survivor selection", () => {
  it("picks the row already holding the canonical id, regardless of createdAt order", () => {
    const rounded = makeRow({
      id: "rounded",
      platformVideoId: "3866951511581976600",
      createdAt: new Date("2026-01-01T00:00:00Z"),
    });
    const exact = makeRow({
      id: "exact",
      platformVideoId: CANONICAL_ID,
      createdAt: new Date("2026-02-01T00:00:00Z"), // NEWER than `rounded`
    });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [rounded, exact], new Set());
    expect(plan.survivor.id).toBe("exact");
    expect(plan.rewriteId).toBe(false);
    expect(plan.losers.map((l) => l.id)).toEqual(["rounded"]);
  });

  it("falls back to the OLDEST row and flags a rewrite when no row holds the canonical id", () => {
    const oldest = makeRow({
      id: "oldest",
      platformVideoId: "3866951511581976600",
      createdAt: new Date("2026-01-01T00:00:00Z"),
    });
    const newer = makeRow({
      id: "newer",
      platformVideoId: "3866951511581976601", // also wrong, also not canonical
      createdAt: new Date("2026-02-01T00:00:00Z"),
    });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [newer, oldest], new Set());
    expect(plan.survivor.id).toBe("oldest");
    expect(plan.rewriteId).toBe(true);
    expect(plan.canonicalId).toBe(CANONICAL_ID);
    expect(plan.losers.map((l) => l.id)).toEqual(["newer"]);
  });
});

describe("buildGroupPlan — null-donor scalar salvage", () => {
  it("takes transcript/mediaUrl/caption from a loser only when the survivor's is null", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      transcript: null,
      mediaUrl: null,
      caption: null,
    });
    const loser = makeRow({
      id: "loser",
      transcript: "hello world",
      mediaUrl: "https://cdn.example.com/v.mp4",
      caption: "a caption",
    });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.transcript).toBe("hello world");
    expect(plan.salvage.mediaUrl).toBe("https://cdn.example.com/v.mp4");
    expect(plan.salvage.caption).toBe("a caption");
    expect(plan.salvagedFields.sort()).toEqual(["caption", "mediaUrl", "transcript"]);
  });

  it("never overwrites a non-null survivor value even when a loser disagrees", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      transcript: "survivor transcript",
      caption: "survivor caption",
    });
    const loser = makeRow({
      id: "loser",
      transcript: "loser transcript",
      caption: "loser caption",
    });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.transcript).toBeUndefined();
    expect(plan.salvage.caption).toBeUndefined();
  });
});

describe("buildGroupPlan — thumbnail pair salvage", () => {
  it("copies thumbnailUrl + thumbnailMirroredAt TOGETHER from a durably-mirrored donor", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      thumbnailUrl: null,
      thumbnailMirroredAt: null,
    });
    const mirroredAt = new Date("2026-03-01T00:00:00Z");
    const loser = makeRow({
      id: "loser",
      thumbnailUrl: "https://media.rippleugc.com/durable.jpg",
      thumbnailMirroredAt: mirroredAt,
    });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.thumbnailUrl).toBe("https://media.rippleugc.com/durable.jpg");
    expect(plan.salvage.thumbnailMirroredAt).toBe(mirroredAt);
    expect(plan.salvagedFields).toContain("thumbnailUrl+thumbnailMirroredAt");
  });

  it("never stamps thumbnailMirroredAt from a URL-only (un-mirrored) donor", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      thumbnailUrl: null,
      thumbnailMirroredAt: null,
    });
    const loser = makeRow({
      id: "loser",
      thumbnailUrl: "https://ephemeral-cdn.example.com/x.jpg",
      thumbnailMirroredAt: null,
    });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.thumbnailUrl).toBe("https://ephemeral-cdn.example.com/x.jpg");
    expect(plan.salvage.thumbnailMirroredAt).toBeUndefined();
    expect(plan.salvagedFields).toContain("thumbnailUrl");
    expect(plan.salvagedFields).not.toContain("thumbnailUrl+thumbnailMirroredAt");
  });
});

describe("buildGroupPlan — S3 video mirror pair salvage", () => {
  it("copies mirroredVideoKey + mirroredVideoAt together, never the key alone", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      mirroredVideoKey: null,
      mirroredVideoAt: null,
    });
    const at = new Date("2026-04-01T00:00:00Z");
    const loser = makeRow({
      id: "loser",
      mirroredVideoKey: "pcv-INSTAGRAM-abc123",
      mirroredVideoAt: at,
    });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.mirroredVideoKey).toBe("pcv-INSTAGRAM-abc123");
    expect(plan.salvage.mirroredVideoAt).toBe(at);
    expect(plan.salvagedFields).toContain("mirroredVideoKey+mirroredVideoAt");
  });
});

describe("buildGroupPlan — enrichment set (hook/format/enrichedAt) + embedding", () => {
  it("moves hook/format/enrichedAt as one set from an enriched donor", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      hook: null,
      format: null,
      enrichedAt: null,
    });
    const enrichedAt = new Date("2026-05-01T00:00:00Z");
    const loser = makeRow({
      id: "loser",
      hook: "You won't believe this",
      format: "POV hook",
      enrichedAt,
    });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.hook).toBe("You won't believe this");
    expect(plan.salvage.format).toBe("POV hook");
    expect(plan.salvage.enrichedAt).toBe(enrichedAt);
    expect(plan.salvagedFields).toContain("hook+format+enrichedAt");
  });

  it("picks an embedding donor that is ALSO enriched over one that merely carries an embedding", () => {
    const survivor = makeRow({ id: "survivor", platformVideoId: CANONICAL_ID });
    const embeddingOnly = makeRow({ id: "embedding-only", enrichedAt: null });
    const enrichedAndEmbedded = makeRow({
      id: "enriched-and-embedded",
      enrichedAt: new Date("2026-01-15T00:00:00Z"),
    });
    const withEmbedding = new Set(["embedding-only", "enriched-and-embedded"]);
    const plan = buildGroupPlan(
      "creator-1",
      SHORTCODE,
      [survivor, embeddingOnly, enrichedAndEmbedded],
      withEmbedding,
    );
    expect(plan.embeddingDonorId).toBe("enriched-and-embedded");
    expect(plan.salvagedFields).toContain("embedding");
  });

  it("does not set an embedding donor when the survivor already carries one", () => {
    const survivor = makeRow({ id: "survivor", platformVideoId: CANONICAL_ID });
    const loser = makeRow({ id: "loser" });
    const plan = buildGroupPlan(
      "creator-1",
      SHORTCODE,
      [survivor, loser],
      new Set(["survivor", "loser"]),
    );
    expect(plan.embeddingDonorId).toBeNull();
  });
});

describe("buildGroupPlan — MAX counters and MIN createdAt", () => {
  it("takes the MAX of viewCount/likeCount/commentCount across the whole group", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      viewCount: 100,
      likeCount: 5,
      commentCount: 50,
    });
    const loserA = makeRow({ id: "loserA", viewCount: 300, likeCount: 2, commentCount: 10 });
    const loserB = makeRow({ id: "loserB", viewCount: 50, likeCount: 40, commentCount: 60 });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loserA, loserB], new Set());
    expect(plan.salvage.viewCount).toBe(300);
    expect(plan.salvage.likeCount).toBe(40);
    expect(plan.salvage.commentCount).toBe(60);
  });

  it("takes the MIN createdAt across the group (earliest discovery wins)", () => {
    const older = new Date("2025-01-01T00:00:00Z");
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      createdAt: new Date("2026-06-01T00:00:00Z"),
    });
    const loser = makeRow({ id: "loser", createdAt: older });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.createdAt).toBe(older);
    expect(plan.salvagedFields).toContain("createdAt");
  });

  it("takes the MAX lastMetricSyncAt and videoMirrorAttemptedAt across the group", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      lastMetricSyncAt: new Date("2026-01-01T00:00:00Z"),
      videoMirrorAttemptedAt: new Date("2026-01-01T00:00:00Z"),
    });
    const laterSync = new Date("2026-07-01T00:00:00Z");
    const laterAttempt = new Date("2026-07-02T00:00:00Z");
    const loser = makeRow({
      id: "loser",
      lastMetricSyncAt: laterSync,
      videoMirrorAttemptedAt: laterAttempt,
    });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.lastMetricSyncAt).toBe(laterSync);
    expect(plan.salvage.videoMirrorAttemptedAt).toBe(laterAttempt);
  });
});

describe("buildGroupPlan — liveness-wins clears (retiredAt / asrDeferredUntil / unEnrichable)", () => {
  it("clears retiredAt when ANY row in the group is active", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      retiredAt: new Date("2026-01-01T00:00:00Z"),
    });
    const loser = makeRow({ id: "loser", retiredAt: null });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.retiredAt).toBeNull();
    expect(plan.salvagedFields).toContain("retiredAt→null");
  });

  it("clears asrDeferredUntil when ANY row in the group is un-deferred", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      asrDeferredUntil: new Date("2026-08-01T00:00:00Z"),
    });
    const loser = makeRow({ id: "loser", asrDeferredUntil: null });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.asrDeferredUntil).toBeNull();
    expect(plan.salvagedFields).toContain("asrDeferredUntil→null");
  });

  it("clears unEnrichable + reason + checkedAt as a SET when any row is enrichable", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      unEnrichable: true,
      unEnrichableReason: "no media",
      unEnrichableCheckedAt: new Date("2026-01-01T00:00:00Z"),
    });
    const loser = makeRow({ id: "loser", unEnrichable: false });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.unEnrichable).toBe(false);
    expect(plan.salvage.unEnrichableReason).toBeNull();
    expect(plan.salvage.unEnrichableCheckedAt).toBeNull();
    expect(plan.salvagedFields).toContain("unEnrichable→false");
  });
});

describe("buildGroupPlan — thumbnailDeadAt liveness-wins salvage (ported from #1066)", () => {
  it("clears thumbnailDeadAt + its 3 companion fields as a SET when any row is alive", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      thumbnailDeadAt: new Date("2026-01-01T00:00:00Z"),
      thumbnailDeadReason: "instagram-status-false",
      thumbnailDeadConfirmedCount: 2,
      thumbnailDeadLastAttemptAt: new Date("2026-01-01T00:00:00Z"),
    });
    const loser = makeRow({ id: "loser", thumbnailDeadAt: null });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.thumbnailDeadAt).toBeNull();
    expect(plan.salvage.thumbnailDeadReason).toBeNull();
    expect(plan.salvage.thumbnailDeadConfirmedCount).toBe(0);
    expect(plan.salvage.thumbnailDeadLastAttemptAt).toBeNull();
    expect(plan.salvagedFields).toContain("thumbnailDeadAt→null");
  });

  it("does NOT clear thumbnailDeadAt when every row in the group agrees it's dead", () => {
    const deadAt = new Date("2026-01-01T00:00:00Z");
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      thumbnailDeadAt: deadAt,
      thumbnailDeadReason: "instagram-status-false",
      thumbnailDeadConfirmedCount: 3,
    });
    const loser = makeRow({ id: "loser", thumbnailDeadAt: deadAt });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.thumbnailDeadAt).toBeUndefined();
    expect(plan.salvage.thumbnailDeadReason).toBeUndefined();
    expect(plan.salvage.thumbnailDeadConfirmedCount).toBeUndefined();
    expect(plan.salvagedFields).not.toContain("thumbnailDeadAt→null");
  });

  it("never touches thumbnailDeadAt when the survivor is already alive (nothing to clear)", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      thumbnailDeadAt: null,
    });
    const loser = makeRow({
      id: "loser",
      thumbnailDeadAt: new Date("2026-01-01T00:00:00Z"),
    });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.thumbnailDeadAt).toBeUndefined();
    expect(plan.salvagedFields).not.toContain("thumbnailDeadAt→null");
  });

  it("clears thumbnailDeadAt in a 3-way group when only ONE sibling is alive", () => {
    const deadAt = new Date("2026-01-01T00:00:00Z");
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      thumbnailDeadAt: deadAt,
      thumbnailDeadReason: "instagram-status-false",
      thumbnailDeadConfirmedCount: 2,
      thumbnailDeadLastAttemptAt: deadAt,
    });
    const stillDeadLoser = makeRow({ id: "still-dead", thumbnailDeadAt: deadAt });
    const aliveLoser = makeRow({ id: "alive", thumbnailDeadAt: null });
    const plan = buildGroupPlan(
      "creator-1",
      SHORTCODE,
      [survivor, stillDeadLoser, aliveLoser],
      new Set(),
    );
    expect(plan.salvage.thumbnailDeadAt).toBeNull();
    expect(plan.salvagedFields).toContain("thumbnailDeadAt→null");
  });
});

describe("buildGroupPlan — 3-way groups", () => {
  it("selects one survivor and two losers, salvaging the best value from either loser independently", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      viewCount: 10,
      transcript: null,
    });
    const loserA = makeRow({ id: "loserA", viewCount: 500, transcript: null });
    const loserB = makeRow({ id: "loserB", viewCount: 20, transcript: "from B" });
    const plan = buildGroupPlan("creator-1", SHORTCODE, [survivor, loserA, loserB], new Set());
    expect(plan.losers.map((l) => l.id).sort()).toEqual(["loserA", "loserB"]);
    expect(plan.salvage.viewCount).toBe(500);
    expect(plan.salvage.transcript).toBe("from B");
  });
});
