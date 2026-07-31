/**
 * lib/ultra/__tests__/script-drop-debrand.test.ts — task #30, R1 seam 4.
 *
 * runUltraScriptDrop must drop scripts for an ULTRA creator's OWN (brand-null)
 * AND COMMUNITY campaigns, not only branded non-community ones. The prior WHERE
 * carried `OR: [{ brandId: null }, { brand.orgType != COMMUNITY }]`, which
 * INCLUDED own but EXCLUDED community — diverging from the debranded downstream
 * seams. This suite pins:
 *
 *   1. the eligibility WHERE keys on the creator's ULTRA plan with NO brand /
 *      community campaign filter (mutation-catchable: re-adding the OR fails it);
 *   2. a creator carrying a brand-null AND a community campaign drops BOTH.
 *
 * Mocked Prisma proves the WHERE SHAPE, not real Postgres filtering (ledger CONCERN).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  listSources: vi.fn(),
  linkReferenceVideo: vi.fn(),
  enqueueEmail: vi.fn(),
  recordAlert: vi.fn(),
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

import { runUltraScriptDrop } from "@/lib/ultra/script-drop";
import { MANAGED_CREATOR_WHERE } from "@/lib/va/managed-creator";

import { ENTITLED_MANAGED_CREATOR } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
const NOW = new Date("2026-07-10T07:00:00.000Z");
const PAST = new Date("2026-01-01T00:00:00.000Z");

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

// Ultra viral-script P2 — must stay deterministic regardless of an ambient
// OPENAI_API_KEY in the shell env (script-drop.ts gates its LLM
// personalization on `hasOpenAIKey()`).
const originalOpenAiKey = process.env.OPENAI_API_KEY;

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.OPENAI_API_KEY;
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.scheduledPost.findMany.mockResolvedValue([]);
  prismaMock.scheduledPost.create.mockResolvedValue({ id: "post-1" });
  prismaMock.scheduledPost.delete.mockResolvedValue({ id: "post-1" });
  prismaMock.scheduledPost.findFirst.mockResolvedValue(null);
  prismaMock.campaignRefreshLink.findMany.mockResolvedValue([]);
  h.listSources.mockResolvedValue(sourceWith({ id: "v1", caption: "hook", transcript: "say hi" }));
  h.linkReferenceVideo.mockResolvedValue(undefined);
  h.enqueueEmail.mockResolvedValue(undefined);
  h.recordAlert.mockResolvedValue(undefined);
});

afterEach(() => {
  process.env.OPENAI_API_KEY = originalOpenAiKey;
});

describe("runUltraScriptDrop — debranded eligibility WHERE (R1 seam 4)", () => {
  it("selects ROSTERED creators' campaigns with NO brand / community exclusion", async () => {
    prismaMock.user.findMany.mockResolvedValue([]);

    await runUltraScriptDrop(NOW);

    const args = prismaMock.user.findMany.mock.calls[0][0];
    // Keyed on roster MEMBERSHIP (spec Q17 deleted the ULTRA plan this used to
    // read). A plan predicate here would drop scripts for all 140 paying
    // PRO/MAX creators, who have no VA to write them.
    expect(args.where).toEqual(MANAGED_CREATOR_WHERE);
    expect(args.where.plan).toBeUndefined();
    const campWhere = args.select.campaigns.where;
    // Only the non-brand campaign-eligibility guards survive.
    expect(campWhere.isMaster).toBe(false);
    expect(campWhere.archivedAt).toBeNull();
    expect(campWhere.dailyVideos).toEqual({ gt: 0 });
    // The retired community/brand exclusion is GONE — a revert re-adds `OR`
    // (or a `brand`/`brandId` filter), which these assertions catch.
    expect(campWhere.OR).toBeUndefined();
    expect(campWhere.brand).toBeUndefined();
    expect(campWhere.brandId).toBeUndefined();
  });

  it("a creator with BOTH a brand-null and a COMMUNITY campaign drops scripts for BOTH", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          // own content — brand-null
          { id: "camp-own", name: "Own", dailyVideos: 1, createdAt: PAST, brandId: null },
          // community — brand set (would have been EXCLUDED before)
          { id: "camp-comm", name: "Community", dailyVideos: 1, createdAt: PAST, brandId: "community-org" },
        ],
      },
    ]);

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.campaigns).toBe(2);
    expect(summary.rowsCreated).toBe(2);
    expect(prismaMock.scheduledPost.create).toHaveBeenCalledTimes(2);
  });
});
