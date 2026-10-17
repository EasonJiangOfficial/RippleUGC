/**
 * Tests for lib/posts/youtube-quota-defer.ts — a YouTube upload that hits the
 * daily "Video Uploads per day" quota is re-scheduled for just after the next
 * midnight-Pacific reset instead of failing for good.
 *
 * Decisive properties:
 *   - the reset instant is midnight America/Los_Angeles, correct across BOTH
 *     DST transitions (PDT = UTC-7, PST = UTC-8)
 *   - a double defer queues ONE retry (idempotent conditional write)
 *   - the deferral lives in the DB (`autoRetryAt`), so the existing sweep —
 *     which also runs at worker boot — picks it up after a restart
 *   - only still-FAILED Post for Me targets, and only for a bounded window
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    postTarget: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    scheduledPost: { findUnique: vi.fn() },
  },
  retryPublishTarget: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/posts/retry-publish", () => ({
  retryPublishTarget: mocks.retryPublishTarget,
}));
vi.mock("@/lib/notification-service", () => ({ notifyCapRetryGaveUp: vi.fn() }));

import {
  nextYouTubeQuotaResetAt,
  scheduleYouTubeQuotaDeferral,
  youtubeQuotaDeferredMessage,
  YOUTUBE_QUOTA_RESET_BUFFER_MS,
} from "@/lib/posts/youtube-quota-defer";
import { recoverCapDeferredTargets } from "@/lib/posts/cap-retry-sweep";
import { YOUTUBE_UPLOAD_QUOTA_MESSAGE } from "@/lib/posts/failure-summary";

const iso = (s: string) => new Date(s).getTime();
const B = YOUTUBE_QUOTA_RESET_BUFFER_MS;

function target(over: Record<string, unknown> = {}) {
  return {
    status: "FAILED",
    autoRetryAt: null,
    connectedAccount: { provider: "POST_FOR_ME" },
    scheduledPost: { scheduledAt: new Date("2026-09-29T21:48:00Z") },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.postTarget.updateMany.mockResolvedValue({ count: 1 });
});

describe("nextYouTubeQuotaResetAt (midnight Pacific)", () => {
  it("PDT: 14:48 PDT Sep 29 -> 00:00 PDT Sep 30 = 07:00Z", () => {
    expect(nextYouTubeQuotaResetAt(iso("2026-09-29T21:48:00Z")).toISOString()).toBe(
      "2026-09-30T07:00:00.000Z",
    );
  });

  it("PST: Dec 10 afternoon -> 00:00 PST = 08:00Z", () => {
    expect(nextYouTubeQuotaResetAt(iso("2026-12-10T22:00:00Z")).toISOString()).toBe(
      "2026-12-11T08:00:00.000Z",
    );
  });

  it("spring forward (Mar 8 2026): the reset that night is still PST midnight", () => {
    // 20:00 PST Mar 7 -> midnight Mar 8 is before the 2am switch -> UTC-8
    expect(nextYouTubeQuotaResetAt(iso("2026-03-08T04:00:00Z")).toISOString()).toBe(
      "2026-03-08T08:00:00.000Z",
    );
    // afternoon Mar 8 (now PDT) -> midnight Mar 9 PDT -> UTC-7
    expect(nextYouTubeQuotaResetAt(iso("2026-03-08T22:00:00Z")).toISOString()).toBe(
      "2026-03-09T07:00:00.000Z",
    );
  });

  it("fall back (Nov 1 2026): midnight Nov 1 is PDT, midnight Nov 2 is PST", () => {
    expect(nextYouTubeQuotaResetAt(iso("2026-11-01T03:00:00Z")).toISOString()).toBe(
      "2026-11-01T07:00:00.000Z",
    );
    expect(nextYouTubeQuotaResetAt(iso("2026-11-01T20:00:00Z")).toISOString()).toBe(
      "2026-11-02T08:00:00.000Z",
    );
  });

  it("exactly at midnight PT -> the NEXT midnight, never now", () => {
    expect(nextYouTubeQuotaResetAt(iso("2026-09-30T07:00:00Z")).toISOString()).toBe(
      "2026-10-01T07:00:00.000Z",
    );
  });
});

describe("scheduleYouTubeQuotaDeferral", () => {
  const NOW = iso("2026-09-29T21:49:48Z");
  const EXPECTED = new Date(iso("2026-09-30T07:00:00Z") + B);

  it("defers a FAILED PFM target to just after the reset", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue(target());
    const res = await scheduleYouTubeQuotaDeferral("t1", NOW);
    expect(res).toEqual({ scheduled: true, nextAt: EXPECTED, exhausted: false });
    const call = mocks.prisma.postTarget.updateMany.mock.calls[0][0];
    expect(call.data).toEqual({ autoRetryAt: EXPECTED });
    // conditional claim: only when nothing is pending
    expect(call.where).toMatchObject({ id: "t1", status: "FAILED" });
    expect(call.where.OR).toEqual([
      { autoRetryAt: null },
      { autoRetryAt: { lte: new Date(NOW) } },
    ]);
  });

  it("double defer is idempotent: a pending future deferral is reported, not rewritten", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue(target({ autoRetryAt: EXPECTED }));
    const res = await scheduleYouTubeQuotaDeferral("t1", NOW + 60_000);
    expect(res).toEqual({ scheduled: false, nextAt: EXPECTED, exhausted: false });
    expect(mocks.prisma.postTarget.updateMany).not.toHaveBeenCalled();
  });

  it("a lost race (count 0) schedules nothing", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue(target());
    mocks.prisma.postTarget.updateMany.mockResolvedValue({ count: 0 });
    const res = await scheduleYouTubeQuotaDeferral("t1", NOW);
    expect(res.scheduled).toBe(false);
  });

  it("never touches a target that is no longer FAILED", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue(target({ status: "PUBLISHED" }));
    expect((await scheduleYouTubeQuotaDeferral("t1", NOW)).scheduled).toBe(false);
    expect(mocks.prisma.postTarget.updateMany).not.toHaveBeenCalled();
  });

  // CHANGED 2026-10-16 (YouTube direct rollout): YOUTUBE_DIRECT is Ripple's
  // OWN Google project, and the same 'Video Uploads per day' 429 there is
  // refused at session init, before any byte, exactly like the PFM case. So it
  // defers the same way. Every OTHER direct provider still never auto-retries:
  // a direct publish whose response was lost may have posted.
  it("defers a YOUTUBE_DIRECT target to the same reset as a Post for Me one", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue(
      target({ connectedAccount: { provider: "YOUTUBE_DIRECT" } }),
    );
    const res = await scheduleYouTubeQuotaDeferral("t1", NOW);
    expect(res.scheduled).toBe(true);
    expect(res.nextAt?.toISOString()).toBe(
      new Date(iso("2026-09-30T07:00:00Z") + B).toISOString(),
    );
  });

  it.each(["META_DIRECT", "TIKTOK_DIRECT", null])(
    "never auto-retries the %s provider (no upstream id to adopt)",
    async (provider) => {
      mocks.prisma.postTarget.findUnique.mockResolvedValue(
        target({ connectedAccount: { provider } }),
      );
      expect((await scheduleYouTubeQuotaDeferral("t1", NOW)).scheduled).toBe(false);
      expect(mocks.prisma.postTarget.updateMany).not.toHaveBeenCalled();
    },
  );

  it("is bounded: past the window it reports exhausted and clears nothing new", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue(
      target({ scheduledPost: { scheduledAt: new Date("2026-09-20T00:00:00Z") } }),
    );
    const res = await scheduleYouTubeQuotaDeferral("t1", NOW);
    expect(res).toEqual({ scheduled: false, nextAt: null, exhausted: true });
    expect(mocks.prisma.postTarget.updateMany).not.toHaveBeenCalled();
  });
});

describe("a deferral survives a worker restart", () => {
  it("the sweep (also run at boot) replays the DB-held deferral once it is due", async () => {
    // Nothing in memory: a fresh process only sees the row the deferral wrote.
    const resetPlusBuffer = iso("2026-09-30T07:00:00Z") + B;
    mocks.prisma.postTarget.findMany.mockResolvedValue([
      { id: "t1", scheduledPostId: "p1" },
    ]);
    mocks.retryPublishTarget.mockResolvedValue({ ok: true, platformPostId: "yt1" });

    const res = await recoverCapDeferredTargets(resetPlusBuffer + 60_000);

    expect(mocks.prisma.postTarget.findMany.mock.calls[0][0].where).toEqual({
      status: "FAILED",
      autoRetryAt: { not: null, lte: new Date(resetPlusBuffer + 60_000) },
    });
    expect(mocks.retryPublishTarget).toHaveBeenCalledWith({ postId: "p1", targetId: "t1" });
    expect(res.republished).toBe(1);
  });
});

describe("creator copy", () => {
  it("promises the automatic post, never 'retry tomorrow'", () => {
    expect(YOUTUBE_UPLOAD_QUOTA_MESSAGE).not.toMatch(/retry tomorrow/i);
    expect(YOUTUBE_UPLOAD_QUOTA_MESSAGE).toMatch(/automatically/i);
    const m = youtubeQuotaDeferredMessage("YOUTUBE @chan", new Date("2026-09-30T07:05:00Z"));
    expect(m).toMatch(/automatically/i);
    expect(m).toMatch(/12:05 AM Pacific/);
    expect(m).not.toMatch(/retry tomorrow/i);
  });
});
