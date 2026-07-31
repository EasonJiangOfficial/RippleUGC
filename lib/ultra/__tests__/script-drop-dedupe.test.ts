/**
 * lib/ultra/__tests__/script-drop-dedupe.test.ts — Ultra viral-script P1,
 * §3.2 cross-day de-duplication (fixes G3).
 *
 * The prior "already used" exclusion only looked at TODAY's rows, so a small
 * linked pool visibly repeated the same reference video day after day. This
 * pins the new behavior:
 *   - a reference video used within the last 90 days is excluded for THAT
 *     creator, across ALL their campaigns (not just the campaign it was
 *     originally dropped for);
 *   - a different creator is NEVER blocked by another creator's usage;
 *   - day 91 (exactly outside the window) allows reuse again.
 *
 * Prisma is mocked; rankInspirationVideos/selectFromTieredPools are the REAL
 * pure functions so the exclusion actually reaches the ranking step.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  listSources: vi.fn(),
  linkReferenceVideo: vi.fn(),
  enqueueEmail: vi.fn(),
  recordAlert: vi.fn(),
  adminRecipients: vi.fn(),
}));

const prismaMock = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  scheduledPost: {
    count: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    findFirst: vi.fn(),
  },
  campaignRefreshLink: { findMany: vi.fn() },
  trendVideo: { findMany: vi.fn() },
  publicCreatorVideo: { findMany: vi.fn() },
  trendingFormatNiche: { findMany: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/refresh/inspiration-read", () => ({
  listCampaignInspirationSourcesFromTargets: (...a: unknown[]) => h.listSources(...a),
}));
vi.mock("@/lib/posts/reference-video", () => ({
  linkReferenceVideo: (...a: unknown[]) => h.linkReferenceVideo(...a),
}));
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (...a: unknown[]) => h.enqueueEmail(...a),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => h.recordAlert(...a),
}));
vi.mock("@/lib/admin-recipients", () => ({
  adminRecipients: (...a: unknown[]) => h.adminRecipients(...a),
}));

import { runUltraScriptDrop, dedupeWindowStart, DEDUPE_WINDOW_DAYS } from "@/lib/ultra/script-drop";

import { ENTITLED_MANAGED_CREATOR } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
const NOW = new Date("2026-07-13T07:00:00.000Z");
const PAST = new Date("2026-01-01T00:00:00.000Z");

/** One inspiration source carrying a single scriptable video. */
function sourceWith(video: { id: string; caption: string | null; transcript: string | null }) {
  return [
    {
      videos: [
        {
          id: video.id,
          caption: video.caption,
          transcript: video.transcript,
          viewCount: 1000,
          postedAt: new Date("2026-07-01T00:00:00.000Z"),
        },
      ],
    },
  ];
}

/** Two-video source so a dedupe exclusion still leaves a fallback candidate. */
function sourceWithTwo() {
  return [
    {
      videos: [
        { id: "v1", caption: "cap 1", transcript: "script 1", viewCount: 5000, postedAt: new Date("2026-07-01T00:00:00.000Z") },
        { id: "v2", caption: "cap 2", transcript: "script 2", viewCount: 1000, postedAt: new Date("2026-07-01T00:00:00.000Z") },
      ],
    },
  ];
}

// Ultra viral-script P2 — this suite pins PRE-P2 (verbatim) behavior and
// must stay deterministic regardless of an ambient OPENAI_API_KEY in the
// shell env: script-drop.ts now gates its LLM personalization step on
// `hasOpenAIKey()`, so an unrelated real key on the machine running the
// suite must never let a live network call slip into these tests.
const originalOpenAiKey = process.env.OPENAI_API_KEY;

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.OPENAI_API_KEY;
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.scheduledPost.create.mockResolvedValue({ id: "post-1" });
  prismaMock.scheduledPost.delete.mockResolvedValue({ id: "post-1" });
  prismaMock.scheduledPost.findFirst.mockResolvedValue(null);
  prismaMock.campaignRefreshLink.findMany.mockResolvedValue([]);
  prismaMock.trendVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatNiche.findMany.mockResolvedValue([]);
  h.linkReferenceVideo.mockResolvedValue(undefined);
  h.enqueueEmail.mockResolvedValue(undefined);
  h.recordAlert.mockResolvedValue(undefined);
  h.adminRecipients.mockResolvedValue(["admin@example.com"]);
});

afterEach(() => {
  process.env.OPENAI_API_KEY = originalOpenAiKey;
});

describe("dedupeWindowStart", () => {
  it("is exactly DEDUPE_WINDOW_DAYS (90) days before `now`", () => {
    expect(DEDUPE_WINDOW_DAYS).toBe(90);
    const start = dedupeWindowStart(NOW);
    const diffDays = (NOW.getTime() - start.getTime()) / (24 * 60 * 60 * 1000);
    expect(diffDays).toBeCloseTo(90, 10);
  });
});

describe("runUltraScriptDrop — 90-day per-creator dedupe (P1 §3.2, fixes G3)", () => {
  it("blocks a repeat of the SAME reference video for the SAME creator within 90 days", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: null },
        ],
      },
    ]);
    h.listSources.mockResolvedValue(sourceWith({ id: "v1", caption: "hook", transcript: "script" }));
    // v1 was already dropped for this creator 10 days ago — well within 90d.
    prismaMock.scheduledPost.findMany.mockResolvedValue([{ referenceVideoId: "v1" }]);

    const summary = await runUltraScriptDrop(NOW);

    // The ONLY candidate is excluded → no row created, admins notified.
    expect(summary.rowsCreated).toBe(0);
    expect(summary.skippedNoInspiration).toBe(1);
    expect(prismaMock.scheduledPost.create).not.toHaveBeenCalled();
  });

  it("blocks the repeat ACROSS the creator's other campaigns (dedupe is per-CREATOR, not per-campaign)", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-B", name: "Bravo", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: null },
        ],
      },
    ]);
    // camp-B's only inspiration video is v1 — but v1 was dropped for THIS creator
    // under a DIFFERENT campaign (camp-A), which the old campaignId-scoped query
    // would have missed.
    h.listSources.mockResolvedValue(sourceWith({ id: "v1", caption: "hook", transcript: "script" }));
    prismaMock.scheduledPost.findMany.mockResolvedValue([{ referenceVideoId: "v1" }]);

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.rowsCreated).toBe(0);
    expect(summary.skippedNoInspiration).toBe(1);

    // Assert the dedupe query itself carries NO campaignId filter — scoped by
    // userId + window only. Mutation-catchable: re-adding a campaignId filter
    // would make the query narrower and this assertion would fail.
    const findManyArgs = prismaMock.scheduledPost.findMany.mock.calls[0][0];
    expect(findManyArgs.where.userId).toBe("u1");
    expect(findManyArgs.where.campaignId).toBeUndefined();
  });

  it("does NOT block a different creator's identical reference video (no cross-creator leakage)", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u-other",
        email: "other@example.com",
        name: "Other",
        ...ENTITLED_MANAGED_CREATOR,
        campaigns: [
          { id: "camp-X", name: "X", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: null },
        ],
      },
    ]);
    h.listSources.mockResolvedValue(sourceWith({ id: "v1", caption: "hook", transcript: "script" }));
    // The dedupe query is scoped to userId="u-other" — Prisma would return no
    // rows for this creator even though "v1" was used by a DIFFERENT creator.
    prismaMock.scheduledPost.findMany.mockResolvedValue([]);

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.rowsCreated).toBe(1);
    expect(prismaMock.scheduledPost.create).toHaveBeenCalledTimes(1);
    // Confirms the query WAS scoped to this creator specifically.
    const findManyArgs = prismaMock.scheduledPost.findMany.mock.calls[0][0];
    expect(findManyArgs.where.userId).toBe("u-other");
  });

  it("day 91 (just outside the 90-day window) allows the video to be reused", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: null },
        ],
      },
    ]);
    h.listSources.mockResolvedValue(sourceWith({ id: "v1", caption: "hook", transcript: "script" }));
    // The mocked findMany simulates Postgres's `gte` filter itself: only
    // return the row if its droppedAt falls within [dedupeWindowStart(NOW), NOW).
    prismaMock.scheduledPost.findMany.mockImplementation(async (args: {
      where: { ultraScriptDroppedAt: { gte: Date } };
    }) => {
      const usedAt = new Date(NOW.getTime() - 91 * 24 * 60 * 60 * 1000);
      return usedAt.getTime() >= args.where.ultraScriptDroppedAt.gte.getTime()
        ? [{ referenceVideoId: "v1" }]
        : [];
    });

    const summary = await runUltraScriptDrop(NOW);

    // 91 days ago is OUTSIDE the 90-day window → not excluded → row created.
    expect(summary.rowsCreated).toBe(1);
    expect(prismaMock.scheduledPost.create).toHaveBeenCalledTimes(1);
  });

  it("day 90 (exactly at the window boundary, `gte`) still excludes the video", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: null },
        ],
      },
    ]);
    // Two candidates so the boundary-excluded one still leaves a fallback pick
    // to prove the OTHER video was genuinely excluded (not a blanket skip).
    h.listSources.mockResolvedValue(sourceWithTwo());
    prismaMock.scheduledPost.findMany.mockImplementation(async (args: {
      where: { ultraScriptDroppedAt: { gte: Date } };
    }) => {
      const usedAt = new Date(NOW.getTime() - 90 * 24 * 60 * 60 * 1000);
      return usedAt.getTime() >= args.where.ultraScriptDroppedAt.gte.getTime()
        ? [{ referenceVideoId: "v1" }]
        : [];
    });

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.rowsCreated).toBe(1);
    // v1 (the hotter video) was excluded; v2 was picked instead.
    expect(h.linkReferenceVideo).toHaveBeenCalledWith(
      "post-1",
      expect.anything(),
      "v2",
      "u1",
    );
  });
});
