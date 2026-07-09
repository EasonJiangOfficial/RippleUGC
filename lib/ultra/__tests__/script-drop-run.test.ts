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
import { describe, it, expect, vi, beforeEach } from "vitest";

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

beforeEach(() => {
  vi.clearAllMocks();
  // No same-day rows already dropped, none used.
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.scheduledPost.findMany.mockResolvedValue([]);
  prismaMock.scheduledPost.create.mockResolvedValue({ id: "post-1" });
  // No RUGC prefix collision by default → the code mint succeeds first try.
  prismaMock.scheduledPost.findFirst.mockResolvedValue(null);
  prismaMock.campaignRefreshLink.findMany.mockResolvedValue([]);
  h.linkReferenceVideo.mockResolvedValue(undefined);
  h.enqueueEmail.mockResolvedValue(undefined);
  h.recordAlert.mockResolvedValue(undefined);
});

describe("runUltraScriptDrop — per-campaign isolation (4.0)", () => {
  it("a mid-loop throw isolates that campaign, alerts it, and STILL processes later campaigns", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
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
    expect(summary.campaignsFailed).toBe(1);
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
        campaigns: [
          { id: "camp-1", name: "One", dailyVideos: 1, createdAt: PAST, brandId: null },
        ],
      },
      {
        id: "u-second",
        email: "second@example.com",
        name: "Second",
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
    expect(summary.campaignsFailed).toBe(1);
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
  });

  it("a hashtag-only caption strips to empty but the row still drops on its script", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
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
