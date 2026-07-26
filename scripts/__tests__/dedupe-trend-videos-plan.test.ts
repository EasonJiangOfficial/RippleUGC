/**
 * Mutation-style unit tests for `buildGroupPlan` — the pure survivor-
 * selection + salvage core of scripts/dedupe-trend-videos.ts.
 *
 * Production data (2026-07-25) exercises most salvage rules but NOT all of
 * them: 0 of the 1,335 real duplicate groups hit the thumbnailUrl/
 * mirroredVideoKey pair rules, the hook+format+enrichedAt+embedding set, the
 * asrDeferredUntil/unEnrichable/thumbnailDeadAt liveness rules, or an
 * identity mismatch. This file exercises every one of those against
 * synthetic fixtures so the untested-by-production branches are still
 * proven correct before an --apply run ever touches them.
 *
 * No database is touched: `buildGroupPlan` is pure (no I/O). Importing the
 * module does import `@/lib/prisma` transitively (mirroring
 * scripts/dedupe-public-creator-videos.ts's own top-level import, and the
 * many route modules already imported across the existing test suite), but
 * `buildGroupPlan` itself never calls it.
 */
import { describe, it, expect } from "vitest";
import { buildGroupPlan, type Row } from "../dedupe-trend-videos";

let seq = 0;
/** Build a synthetic TrendVideo row with sane defaults; override per test. */
function makeRow(overrides: Partial<Row> = {}): Row {
  seq++;
  return {
    id: `row-${seq}`,
    nicheId: "niche-1",
    creatorHandle: "some.creator",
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
    discoveredAt: new Date("2026-01-01T00:00:00Z"),
    transcript: null,
    hook: null,
    format: null,
    enrichedAt: null,
    asrDeferredUntil: null,
    unEnrichable: false,
    unEnrichableReason: null,
    unEnrichableCheckedAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  } as Row;
}

// A real IG shortcode whose canonical (BigInt-decoded) pk we can assert
// against — from a real duplicate group in the production dry run.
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
    const plan = buildGroupPlan(SHORTCODE, [rounded, exact], new Set());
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
    const plan = buildGroupPlan(SHORTCODE, [newer, oldest], new Set());
    expect(plan.survivor.id).toBe("oldest");
    expect(plan.rewriteId).toBe(true);
    expect(plan.canonicalId).toBe(CANONICAL_ID);
    expect(plan.losers.map((l) => l.id)).toEqual(["newer"]);
  });

  it("is deterministic across input order (canonical holder wins regardless of array position)", () => {
    const exact = makeRow({ id: "exact", platformVideoId: CANONICAL_ID });
    const rounded = makeRow({ id: "rounded", platformVideoId: "3866951511581976600" });
    const planA = buildGroupPlan(SHORTCODE, [exact, rounded], new Set());
    const planB = buildGroupPlan(SHORTCODE, [rounded, exact], new Set());
    expect(planA.survivor.id).toBe("exact");
    expect(planB.survivor.id).toBe("exact");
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
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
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
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.transcript).toBeUndefined();
    expect(plan.salvage.caption).toBeUndefined();
    expect(plan.salvagedFields).not.toContain("transcript");
    expect(plan.salvagedFields).not.toContain("caption");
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
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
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
      thumbnailMirroredAt: null, // never mirrored
    });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.thumbnailUrl).toBe("https://ephemeral-cdn.example.com/x.jpg");
    expect(plan.salvage.thumbnailMirroredAt).toBeUndefined();
    expect(plan.salvagedFields).toContain("thumbnailUrl");
    expect(plan.salvagedFields).not.toContain("thumbnailUrl+thumbnailMirroredAt");
  });

  it("leaves thumbnails alone when the survivor is already durably mirrored", () => {
    const mirroredAt = new Date("2026-01-05T00:00:00Z");
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      thumbnailUrl: "https://media.rippleugc.com/already.jpg",
      thumbnailMirroredAt: mirroredAt,
    });
    const loser = makeRow({
      id: "loser",
      thumbnailUrl: "https://media.rippleugc.com/other.jpg",
      thumbnailMirroredAt: new Date("2026-02-01T00:00:00Z"),
    });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.thumbnailUrl).toBeUndefined();
    expect(plan.salvage.thumbnailMirroredAt).toBeUndefined();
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
      mirroredVideoKey: "trend-INSTAGRAM-abc123",
      mirroredVideoAt: at,
    });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.mirroredVideoKey).toBe("trend-INSTAGRAM-abc123");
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
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.hook).toBe("You won't believe this");
    expect(plan.salvage.format).toBe("POV hook");
    expect(plan.salvage.enrichedAt).toBe(enrichedAt);
    expect(plan.salvagedFields).toContain("hook+format+enrichedAt");
  });

  it("never touches hook/format when the survivor is already enriched, even if a loser also is", () => {
    const enrichedAt = new Date("2026-01-10T00:00:00Z");
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      hook: "survivor hook",
      format: "survivor format",
      enrichedAt,
    });
    const loser = makeRow({
      id: "loser",
      hook: "loser hook",
      format: "loser format",
      enrichedAt: new Date("2026-06-01T00:00:00Z"),
    });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.hook).toBeUndefined();
    expect(plan.salvage.format).toBeUndefined();
    expect(plan.salvage.enrichedAt).toBeUndefined();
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
      SHORTCODE,
      [survivor, embeddingOnly, enrichedAndEmbedded],
      withEmbedding,
    );
    expect(plan.embeddingDonorId).toBe("enriched-and-embedded");
    expect(plan.salvagedFields).toContain("embedding");
  });

  it("falls back to any embedding-carrying donor when none is also enriched", () => {
    const survivor = makeRow({ id: "survivor", platformVideoId: CANONICAL_ID });
    const loser = makeRow({ id: "loser", enrichedAt: null });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set(["loser"]));
    expect(plan.embeddingDonorId).toBe("loser");
  });

  it("does not set an embedding donor when the survivor already carries one", () => {
    const survivor = makeRow({ id: "survivor", platformVideoId: CANONICAL_ID });
    const loser = makeRow({ id: "loser" });
    const plan = buildGroupPlan(
      SHORTCODE,
      [survivor, loser],
      new Set(["survivor", "loser"]),
    );
    expect(plan.embeddingDonorId).toBeNull();
  });
});

describe("buildGroupPlan — MAX counters and MIN discoveredAt", () => {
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
    const plan = buildGroupPlan(SHORTCODE, [survivor, loserA, loserB], new Set());
    expect(plan.salvage.viewCount).toBe(300);
    expect(plan.salvage.likeCount).toBe(40);
    expect(plan.salvage.commentCount).toBe(60);
  });

  it("does not touch counters when the survivor already holds the group max", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      viewCount: 1000,
      likeCount: 1000,
      commentCount: 1000,
    });
    const loser = makeRow({ id: "loser", viewCount: 1, likeCount: 1, commentCount: 1 });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.viewCount).toBeUndefined();
    expect(plan.salvage.likeCount).toBeUndefined();
    expect(plan.salvage.commentCount).toBeUndefined();
  });

  it("takes the MIN discoveredAt across the group (never lets a merge look freshly-discovered)", () => {
    const older = new Date("2025-01-01T00:00:00Z");
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      discoveredAt: new Date("2026-06-01T00:00:00Z"),
    });
    const loser = makeRow({ id: "loser", discoveredAt: older });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.discoveredAt).toBe(older);
    expect(plan.salvagedFields).toContain("discoveredAt");
  });

  it("takes the MAX videoMirrorAttemptedAt across the group", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      videoMirrorAttemptedAt: new Date("2026-01-01T00:00:00Z"),
    });
    const later = new Date("2026-07-01T00:00:00Z");
    const loser = makeRow({ id: "loser", videoMirrorAttemptedAt: later });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.videoMirrorAttemptedAt).toBe(later);
  });
});

describe("buildGroupPlan — liveness-wins clears (asrDeferredUntil / unEnrichable / thumbnailDeadAt)", () => {
  it("clears asrDeferredUntil when ANY row in the group is un-deferred", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      asrDeferredUntil: new Date("2026-08-01T00:00:00Z"),
    });
    const loser = makeRow({ id: "loser", asrDeferredUntil: null });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.asrDeferredUntil).toBeNull();
    expect(plan.salvagedFields).toContain("asrDeferredUntil→null");
  });

  it("does NOT clear asrDeferredUntil when every row in the group is still deferred", () => {
    const until = new Date("2026-08-01T00:00:00Z");
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      asrDeferredUntil: until,
    });
    const loser = makeRow({ id: "loser", asrDeferredUntil: until });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.asrDeferredUntil).toBeUndefined();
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
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.unEnrichable).toBe(false);
    expect(plan.salvage.unEnrichableReason).toBeNull();
    expect(plan.salvage.unEnrichableCheckedAt).toBeNull();
    expect(plan.salvagedFields).toContain("unEnrichable→false");
  });

  it("does NOT clear unEnrichable when every row in the group agrees it's unenrichable", () => {
    const survivor = makeRow({ id: "survivor", platformVideoId: CANONICAL_ID, unEnrichable: true });
    const loser = makeRow({ id: "loser", unEnrichable: true });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.unEnrichable).toBeUndefined();
  });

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
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.thumbnailDeadAt).toBeNull();
    expect(plan.salvage.thumbnailDeadReason).toBeNull();
    expect(plan.salvage.thumbnailDeadConfirmedCount).toBe(0);
    expect(plan.salvage.thumbnailDeadLastAttemptAt).toBeNull();
    expect(plan.salvagedFields).toContain("thumbnailDeadAt→null");
  });

  it("does NOT clear thumbnailDeadAt when every row in the group agrees it's dead", () => {
    const deadAt = new Date("2026-01-01T00:00:00Z");
    const survivor = makeRow({ id: "survivor", platformVideoId: CANONICAL_ID, thumbnailDeadAt: deadAt });
    const loser = makeRow({ id: "loser", thumbnailDeadAt: deadAt });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.salvage.thumbnailDeadAt).toBeUndefined();
  });
});

describe("buildGroupPlan — identity mismatch detection (nicheId / creatorHandle)", () => {
  it("flags nicheMismatch when the group's rows disagree on nicheId, and never auto-resolves it", () => {
    const survivor = makeRow({ id: "survivor", platformVideoId: CANONICAL_ID, nicheId: "niche-A" });
    const loser = makeRow({ id: "loser", nicheId: "niche-B" });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.nicheMismatch).toBe(true);
    // nicheId is never a salvage target (identity field, not content) — it
    // shouldn't even appear as a key on the update input.
    expect(Object.keys(plan.salvage)).not.toContain("nicheId");
  });

  it("flags handleMismatch when the group's rows disagree on creatorHandle", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      creatorHandle: "handle.a",
    });
    const loser = makeRow({ id: "loser", creatorHandle: "handle.b" });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.handleMismatch).toBe(true);
  });

  it("does not flag either mismatch when the group agrees (the real-world case, verified against production)", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      nicheId: "niche-A",
      creatorHandle: "same.handle",
    });
    const loser = makeRow({ id: "loser", nicheId: "niche-A", creatorHandle: "same.handle" });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loser], new Set());
    expect(plan.nicheMismatch).toBe(false);
    expect(plan.handleMismatch).toBe(false);
  });
});

describe("buildGroupPlan — 3-way groups (production has 135 of these)", () => {
  it("selects one survivor and two losers, salvaging the best value from either loser independently", () => {
    const survivor = makeRow({
      id: "survivor",
      platformVideoId: CANONICAL_ID,
      viewCount: 10,
      transcript: null,
    });
    const loserA = makeRow({ id: "loserA", viewCount: 500, transcript: null });
    const loserB = makeRow({ id: "loserB", viewCount: 20, transcript: "from B" });
    const plan = buildGroupPlan(SHORTCODE, [survivor, loserA, loserB], new Set());
    expect(plan.losers.map((l) => l.id).sort()).toEqual(["loserA", "loserB"]);
    expect(plan.salvage.viewCount).toBe(500);
    expect(plan.salvage.transcript).toBe("from B");
  });
});
