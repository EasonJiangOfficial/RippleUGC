/**
 * lib/ultra/__tests__/script-drop-run.test.ts — runUltraScriptDrop loop hardening.
 *
 * Covers two confirmed findings on the daily Ultra script-drop:
 *   4.0 Per-campaign isolation: one creator's throw must NOT abort the double
 *       loop and zero out the day for every LATER creator. Each failure is
 *       alerted (entity-scoped per campaign) and the loop continues.
 *   4.1 Caption parity: the auto-drop description must strip hashtags, matching
 *       the owner's manual-attach decision (reference-video auto-fill).
 *
 * Prisma + the I/O collaborators are mocked; rankInspirationVideos and the
 * email builder are the REAL pure functions so the pipeline reaches create().
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Prisma } from "@prisma/client";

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
    // Compensation delete for the create+link atomicity (W3): a link failure
    // rolls the just-created row back so no orphan survives.
    delete: vi.fn(),
    // Prefix-collision probe for mintUltraScriptPostId (unique RUGC code mint).
    findFirst: vi.fn(),
  },
  campaignRefreshLink: { findMany: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/refresh/inspiration-read", () => ({
  listCampaignInspirationSourcesFromTargets: (...a: unknown[]) =>
    h.listSources(...a),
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

import { ENTITLED_MANAGED_CREATOR, lapsedManagedCreator } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
const NOW = new Date("2026-07-08T07:00:00.000Z");
const PAST = new Date("2026-01-01T00:00:00.000Z");

/** One inspiration source carrying a single scriptable video. */
function sourceWith(video: {
  id: string;
  caption: string | null;
  transcript: string | null;
}) {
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
  // No same-day rows already dropped, none used.
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.scheduledPost.findMany.mockResolvedValue([]);
  prismaMock.scheduledPost.create.mockResolvedValue({ id: "post-1" });
  prismaMock.scheduledPost.delete.mockResolvedValue({ id: "post-1" });
  // No RUGC prefix collision by default → the code mint succeeds first try.
  prismaMock.scheduledPost.findFirst.mockResolvedValue(null);
  prismaMock.campaignRefreshLink.findMany.mockResolvedValue([]);
  h.linkReferenceVideo.mockResolvedValue(undefined);
  h.enqueueEmail.mockResolvedValue(undefined);
  h.recordAlert.mockResolvedValue(undefined);
});

afterEach(() => {
  process.env.OPENAI_API_KEY = originalOpenAiKey;
});

describe("runUltraScriptDrop — entitlement × membership", () => {
  it("SKIPS a LAPSED-TRIAL rostered creator and still drops for an entitled one", async () => {
    // The roster query narrows by membership only (effectivePlan is not
    // expressible as a Prisma filter), so the entitlement half runs in JS. A
    // lapsed creator stops receiving dropped scripts — and `ensureDailyRows`
    // correspondingly stops suppressing their ordinary self-serve rows, so they
    // are never left with no rows at all.
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u-lapsed",
        email: "lapsed@example.com",
        name: "Lapsed",
        ...lapsedManagedCreator(),
        campaigns: [
          { id: "camp-L", name: "Lapsed", dailyVideos: 1, createdAt: PAST, brandId: null },
        ],
      },
      {
        id: "u-entitled",
        email: "entitled@example.com",
        name: "Entitled",
        ...ENTITLED_MANAGED_CREATOR,
        campaigns: [
          { id: "camp-E", name: "Entitled", dailyVideos: 1, createdAt: PAST, brandId: null },
        ],
      },
    ]);
    h.listSources.mockResolvedValue(
      sourceWith({ id: "v1", caption: "hook line", transcript: "say hi" }),
    );

    const summary = await runUltraScriptDrop(NOW);

    // Only the entitled creator was processed.
    expect(summary.creators).toBe(1);
    expect(summary.campaigns).toBe(1);
    // ROW PRESERVATION: the drop never deletes an assignment — it has no
    // vaAssignment capability at all.
    expect("vaAssignment" in prismaMock).toBe(false);
  });
});

describe("runUltraScriptDrop — per-campaign isolation (4.0)", () => {
  it("a mid-loop throw isolates that campaign, alerts it, and STILL processes later campaigns", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null },
          { id: "camp-B", name: "Bravo", dailyVideos: 1, createdAt: PAST, brandId: null },
        ],
      },
    ]);
    // Both campaigns have inspiration; camp-A's linkReferenceVideo explodes.
    h.listSources.mockResolvedValue(
      sourceWith({ id: "v1", caption: "hook line", transcript: "say hi" }),
    );
    h.linkReferenceVideo
      .mockRejectedValueOnce(new Error("PCV row vanished"))
      .mockResolvedValue(undefined);

    // MUST resolve — the throw is never allowed to propagate to the cron.
    const summary = await runUltraScriptDrop(NOW);

    // The LATER campaign was still processed → its row was created.
    expect(summary.rowsCreated).toBe(1);
    expect(summary.campaigns).toBe(2);
    expect(summary.creators).toBe(1);
    // W3: camp-A's failure is now isolated at the SLOT level (a per-slot
    // linkReferenceVideo throw), so the CAMPAIGN did not fail — it is counted as a
    // failed slot, and the loop continued to camp-B.
    expect(summary.campaignsFailed).toBe(0);
    expect(summary.slotsFailed).toBe(1);
    expect(summary.slotConflicts).toBe(0);
    // W3 atomicity: camp-A's link throw COMPENSATED the just-created row — no
    // orphan script row is left behind (deleted exactly once, for that row).
    expect(prismaMock.scheduledPost.delete).toHaveBeenCalledTimes(1);
    expect(prismaMock.scheduledPost.delete.mock.calls[0][0]).toEqual({
      where: { id: "post-1" },
    });
    // Both campaigns were attempted (loop did not abort at the first throw).
    expect(h.linkReferenceVideo).toHaveBeenCalledTimes(2);
    // Exactly one alert, entity-scoped to the FAILED campaign.
    expect(h.recordAlert).toHaveBeenCalledTimes(1);
    const alert = h.recordAlert.mock.calls[0][0];
    expect(alert.severity).toBe("ERROR");
    expect(alert.entityType).toBe("campaign");
    expect(alert.entityId).toBe("camp-A");
    // The surviving campaign still enqueued its creator email.
    expect(h.enqueueEmail).toHaveBeenCalledTimes(1);
  });

  it("a throw in an EARLIER creator does not zero out a LATER creator's whole drop", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u-first",
        email: "first@example.com",
        name: "First",
        ...ENTITLED_MANAGED_CREATOR,
        campaigns: [
          { id: "camp-1", name: "One", dailyVideos: 1, createdAt: PAST, brandId: null },
        ],
      },
      {
        id: "u-second",
        email: "second@example.com",
        name: "Second",
        ...ENTITLED_MANAGED_CREATOR,
        campaigns: [
          { id: "camp-2", name: "Two", dailyVideos: 1, createdAt: PAST, brandId: null },
        ],
      },
    ]);
    h.listSources.mockResolvedValue(
      sourceWith({ id: "v1", caption: "hook", transcript: "script" }),
    );
    // First creator's create() rejects; second creator must be untouched.
    prismaMock.scheduledPost.create
      .mockRejectedValueOnce(new Error("transient DB error"))
      .mockResolvedValue({ id: "post-2" });

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.creators).toBe(2);
    // W3: the create failure is isolated per-slot; the campaign itself didn't
    // throw, so it is a failed SLOT — the later creator's whole drop is untouched.
    expect(summary.campaignsFailed).toBe(0);
    expect(summary.slotsFailed).toBe(1);
    // The second creator's day is intact — a full row was dropped for them.
    expect(summary.rowsCreated).toBe(1);
    expect(h.recordAlert).toHaveBeenCalledTimes(1);
    expect(h.recordAlert.mock.calls[0][0].entityId).toBe("camp-1");
  });
});

describe("runUltraScriptDrop — caption hashtag stripping (4.1)", () => {
  it("strips hashtags from the persisted description (parity with manual attach)", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null },
        ],
      },
    ]);
    h.listSources.mockResolvedValue(
      sourceWith({
        id: "v1",
        caption: "Buy now #ad #sponsored deal",
        transcript: "Say hello and smile",
      }),
    );

    await runUltraScriptDrop(NOW);

    expect(prismaMock.scheduledPost.create).toHaveBeenCalledTimes(1);
    const data = prismaMock.scheduledPost.create.mock.calls[0][0].data;
    // Hashtags removed, collapsed whitespace, trimmed.
    expect(data.description).toBe("Buy now deal");
    expect(data.description).not.toContain("#");
    // The script (from transcript) is untouched by the strip.
    expect(data.script).toBe("Say hello and smile");
    // W1 (gate correction): a script row is created UNFLAGGED — it does NOT enter
    // the managed scheduling protocol until its first dispatch (which stamps the
    // flag). So the create must NOT set vaGridManaged (stays default false), which
    // is what keeps the daily drop off the partial slot-unique index entirely.
    expect(data.vaGridManaged).toBeUndefined();
  });

  it("a hashtag-only caption strips to empty but the row still drops on its script", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null },
        ],
      },
    ]);
    h.listSources.mockResolvedValue(
      sourceWith({
        id: "v1",
        caption: "#viral #fyp #trending",
        transcript: "Deliver the hook in the first two seconds",
      }),
    );

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.rowsCreated).toBe(1);
    const data = prismaMock.scheduledPost.create.mock.calls[0][0].data;
    expect(data.description).toBe(""); // stripped to nothing
    expect(data.script).toBe("Deliver the hook in the first two seconds");
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// W3 — per-SLOT isolation within a campaign's day.
// ═════════════════════════════════════════════════════════════════════════════

/** One inspiration source carrying N scriptable videos (distinct ids). */
function sourceWithMany(count: number) {
  return [
    {
      videos: Array.from({ length: count }, (_, i) => ({
        id: `v${i + 1}`,
        caption: `caption ${i + 1}`,
        transcript: `script line ${i + 1}`,
        viewCount: 1000 - i,
        postedAt: new Date("2026-07-01T00:00:00.000Z"),
      })),
    },
  ];
}

/** A REAL slot-unique P2002 (campaignId, scheduledAt) — isSlotConflictError only
 *  matches a genuine PrismaClientKnownRequestError instance. */
function slotConflictError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "6.19.3",
    meta: { target: "ScheduledPost_campaignId_scheduledAt_active_key" },
  });
}

describe("runUltraScriptDrop — per-slot isolation (W3)", () => {
  it("slot-0 create throws (genuine) → slots 1 & 2 still attempted, that slot alerted, campaign not failed", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 3, createdAt: PAST, brandId: null },
        ],
      },
    ]);
    h.listSources.mockResolvedValue(sourceWithMany(3));
    // The FIRST slot's create explodes; the remaining two must still be attempted.
    prismaMock.scheduledPost.create
      .mockRejectedValueOnce(new Error("transient write error"))
      .mockResolvedValue({ id: "post-ok" });

    const summary = await runUltraScriptDrop(NOW);

    // All three deficit slots were attempted — the loop did NOT abort at slot 0.
    expect(prismaMock.scheduledPost.create).toHaveBeenCalledTimes(3);
    // Two survivors created; one genuine slot failure; campaign itself intact.
    expect(summary.rowsCreated).toBe(2);
    expect(summary.slotsFailed).toBe(1);
    expect(summary.slotConflicts).toBe(0);
    expect(summary.campaignsFailed).toBe(0);
    // The genuine per-slot failure is alerted (ERROR, entity-scoped per campaign).
    expect(h.recordAlert).toHaveBeenCalledTimes(1);
    const alert = h.recordAlert.mock.calls[0][0];
    expect(alert.severity).toBe("ERROR");
    expect(alert.entityId).toBe("camp-A");
  });

  it("a slot-unique collision is classified DISTINCTLY — counted as a conflict + a WARN alert, NEVER a WORKER_UNHANDLED_ERROR", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null },
        ],
      },
    ]);
    h.listSources.mockResolvedValue(sourceWithMany(1));
    prismaMock.scheduledPost.create.mockRejectedValue(slotConflictError());

    const summary = await runUltraScriptDrop(NOW);

    // The benign slot collision is counted apart from genuine failures…
    expect(summary.slotConflicts).toBe(1);
    expect(summary.slotsFailed).toBe(0);
    expect(summary.rowsCreated).toBe(0);
    expect(summary.campaignsFailed).toBe(0);
    // The create failed BEFORE the row persisted → nothing to compensate.
    expect(prismaMock.scheduledPost.delete).not.toHaveBeenCalled();
    // …and it is surfaced as a DISTINCT WARN alert (ULTRA_SLOT_CONFLICT),
    // entity-scoped per campaign — NEVER escalated to a WORKER_UNHANDLED_ERROR.
    expect(h.recordAlert).toHaveBeenCalledTimes(1);
    const alert = h.recordAlert.mock.calls[0][0];
    expect(alert.severity).toBe("WARN");
    expect(alert.code).toBe("ULTRA_SLOT_CONFLICT");
    expect(alert.code).not.toBe("WORKER_UNHANDLED_ERROR");
    expect(alert.entityType).toBe("campaign");
    expect(alert.entityId).toBe("camp-A");
  });

  it("an error BEFORE the slot loop still fails the whole campaign (outer isolation intact)", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null },
        ],
      },
    ]);
    // The pre-loop deficit count throws → processCampaign fails as a whole, before
    // any slot is attempted. This must still be a CAMPAIGN failure, not a slot one.
    prismaMock.scheduledPost.count.mockRejectedValue(new Error("db down"));

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.campaignsFailed).toBe(1);
    expect(summary.slotsFailed).toBe(0);
    expect(summary.slotConflicts).toBe(0);
    expect(prismaMock.scheduledPost.create).not.toHaveBeenCalled();
    expect(h.recordAlert).toHaveBeenCalledTimes(1);
    expect(h.recordAlert.mock.calls[0][0].entityId).toBe("camp-A");
  });
});
