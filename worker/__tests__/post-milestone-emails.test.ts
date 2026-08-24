/**
 * Tests for the post view-milestone congrats cron body:
 *  - the highest newly-crossed tier is emailed once with the
 *    `post-milestone:{id}:{tier}` messageKey and the column advances,
 *  - enqueue-before-update ordering: a failed enqueue leaves the column
 *    untouched (next run retries; the messageKey dedupes),
 *  - opted-out creators get NO email but the column STILL advances,
 *  - the per-run cap defers overflow with the highest tiers prioritized,
 *  - the lean scan's where-clause shape (first tier floor, top-tier skip).
 *
 * Mock hygiene: helpers fully mockReset() shared fns before queueing
 * fixtures (vi.clearAllMocks does not drain once-queues).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findMany: vi.fn(), update: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: mockRecordAlert,
  }),
);

const mockEnqueueEmail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: mockEnqueueEmail }));

import {
  MILESTONE_EMAILS_PER_RUN_CAP,
  runPostMilestoneEmails,
} from "@/worker/post-milestone-emails";

interface PostFixture {
  id: string;
  viewCount: number;
  milestoneEmailedViews?: number | null;
  platform?: string;
  email?: string | null;
  emailOnPerformance?: boolean;
  /** Creator owning the post — defaults to a per-post unique creator. */
  userId?: string;
}

/** FULL reset + queue the lean scan and the detail load for `posts`. */
function stubPosts(posts: PostFixture[]) {
  mockPrisma.platformPost.findMany.mockReset();
  mockPrisma.platformPost.update.mockReset();
  mockEnqueueEmail.mockReset();
  mockRecordAlert.mockReset();
  mockRecordAlert.mockResolvedValue(undefined);
  mockEnqueueEmail.mockResolvedValue({ outboxId: "ob-1", deduped: false });
  mockPrisma.platformPost.update.mockResolvedValue({});

  // 1st findMany: the lean scan. 2nd findMany: detail load for selected ids
  // (the worker maps rows by id, so returning extras is harmless).
  mockPrisma.platformPost.findMany
    .mockResolvedValueOnce(
      posts.map((p) => ({
        id: p.id,
        viewCount: p.viewCount,
        milestoneEmailedViews: p.milestoneEmailedViews ?? null,
        // The lean scan now carries the creator for the per-creator cap.
        connectedAccount: { userId: p.userId ?? `user-${p.id}` },
      })),
    )
    .mockResolvedValueOnce(
      posts.map((p) => ({
        id: p.id,
        platformPostId: `ext-${p.id}`,
        platform: p.platform ?? "TIKTOK",
        caption: `Caption for ${p.id}`,
        mediaUrl: null,
        viewCount: p.viewCount,
        connectedAccount: {
          username: "alice",
          user: {
            id: `user-${p.id}`,
            email: p.email === undefined ? `${p.id}@x.com` : p.email,
            name: "Alice",
            emailOnPerformance: p.emailOnPerformance ?? true,
          },
        },
      })),
    );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runPostMilestoneEmails · happy path", () => {
  it("emails the HIGHEST newly-crossed tier and advances the column", async () => {
    stubPosts([{ id: "p1", viewCount: 60_000 }]); // 3k → 60k jump style
    const summary = await runPostMilestoneEmails();

    expect(summary).toMatchObject({
      scanned: 1,
      selected: 1,
      emailed: 1,
      deduped: 0,
      optedOut: 0,
      overflow: 0,
      errors: 0,
    });
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    const arg = mockEnqueueEmail.mock.calls[0][0];
    expect(arg.messageKey).toBe("post-milestone:p1:50000");
    expect(arg.to).toBe("p1@x.com");
    expect(arg.subject).toBe("50,000 views. This is a breakout");
    expect(arg.html).toContain("Caption for p1");
    expect(arg.html).toContain("https://www.tiktok.com/@alice/video/ext-p1");

    expect(mockPrisma.platformPost.update).toHaveBeenCalledTimes(1);
    expect(mockPrisma.platformPost.update.mock.calls[0][0]).toEqual({
      where: { id: "p1" },
      data: { milestoneEmailedViews: 50_000 },
    });
  });

  it("a post already emailed at its highest reached tier sends nothing", async () => {
    stubPosts([{ id: "p1", viewCount: 60_000, milestoneEmailedViews: 50_000 }]);
    const summary = await runPostMilestoneEmails();

    expect(summary).toMatchObject({ scanned: 1, selected: 0, emailed: 0 });
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("scans with the first-tier floor, active accounts, and the top-tier skip", async () => {
    stubPosts([]);
    await runPostMilestoneEmails();

    const arg = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.viewCount).toEqual({ gte: 5_000 });
    expect(arg.where.connectedAccount).toEqual({ disconnectedAt: null });
    expect(arg.where.OR).toEqual([
      { milestoneEmailedViews: null },
      { milestoneEmailedViews: { lt: 1_000_000 } },
    ]);
    // Lean scan only — no detail columns, no money. The creator id rides
    // along (per-creator cap grouping), nothing else from the account.
    expect(Object.keys(arg.select).sort()).toEqual(
      ["connectedAccount", "id", "milestoneEmailedViews", "viewCount"].sort(),
    );
    expect(arg.select.connectedAccount).toEqual({
      select: { userId: true },
    });
  });
});

describe("runPostMilestoneEmails · opt-out", () => {
  it("skips the email but STILL advances the column", async () => {
    stubPosts([
      { id: "p1", viewCount: 12_000, emailOnPerformance: false },
    ]);
    const summary = await runPostMilestoneEmails();

    expect(summary).toMatchObject({ emailed: 0, optedOut: 1, errors: 0 });
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
    // Marker advanced so a later opt-in never unleashes stale congrats.
    expect(mockPrisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { milestoneEmailedViews: 10_000 },
    });
  });

  it("treats a missing email address like an opt-out", async () => {
    stubPosts([{ id: "p1", viewCount: 5_000, email: null }]);
    const summary = await runPostMilestoneEmails();
    expect(summary).toMatchObject({ emailed: 0, optedOut: 1 });
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.update).toHaveBeenCalledTimes(1);
  });
});

describe("runPostMilestoneEmails · fail-soft + ordering", () => {
  it("a failed enqueue leaves the column untouched and the run continues", async () => {
    stubPosts([
      { id: "p-big", viewCount: 1_100_000 },
      { id: "p-small", viewCount: 5_200 },
    ]);
    // Highest tier goes first (1M), and its enqueue explodes.
    mockEnqueueEmail
      .mockRejectedValueOnce(new Error("outbox exploded"))
      .mockResolvedValueOnce({ outboxId: "ob-2", deduped: false });

    const summary = await runPostMilestoneEmails();

    expect(summary).toMatchObject({ emailed: 1, errors: 1 });
    // p-big's column was NOT advanced (next run retries; messageKey dedupes).
    const updatedIds = mockPrisma.platformPost.update.mock.calls.map(
      (c) => c[0].where.id,
    );
    expect(updatedIds).toEqual(["p-small"]);
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0]).toMatchObject({
      severity: "ERROR",
      source: "cron/post-milestone-emails",
      code: "WORKER_UNHANDLED_ERROR",
    });
  });

  it("counts an outbox dedupe (retry after a failed column write) separately", async () => {
    stubPosts([{ id: "p1", viewCount: 5_000 }]);
    mockEnqueueEmail.mockResolvedValue({ outboxId: "ob-1", deduped: true });

    const summary = await runPostMilestoneEmails();
    expect(summary).toMatchObject({ emailed: 0, deduped: 1, errors: 0 });
    // The column write still happens so the post stops re-selecting.
    expect(mockPrisma.platformPost.update).toHaveBeenCalledTimes(1);
  });
});

describe("runPostMilestoneEmails · per-run cap", () => {
  it("the default cap is 50 (the 2026-06-11 incident proved 200 starves the quota)", () => {
    expect(MILESTONE_EMAILS_PER_RUN_CAP).toBe(50);
  });

  it("defers overflow beyond the cap, prioritizing the highest tiers", async () => {
    stubPosts([
      { id: "p-small", viewCount: 5_500 },
      { id: "p-big", viewCount: 1_200_000 },
      { id: "p-mid", viewCount: 120_000 },
    ]);
    const summary = await runPostMilestoneEmails({ cap: 2 });

    expect(summary).toMatchObject({
      scanned: 3,
      selected: 2,
      emailed: 2,
      overflow: 1,
    });
    const keys = mockEnqueueEmail.mock.calls.map((c) => c[0].messageKey);
    expect(keys).toEqual([
      "post-milestone:p-big:1000000",
      "post-milestone:p-mid:100000",
    ]);
  });

  it("regression: >50 qualifying posts select exactly 50 by default", async () => {
    // 60 distinct creators so the per-creator cap never interferes — this
    // isolates the run cap that flooded the Resend quota in the incident.
    stubPosts(
      Array.from({ length: 60 }, (_, i) => ({
        id: `p-${i}`,
        viewCount: 60_000,
      })),
    );
    const summary = await runPostMilestoneEmails();

    expect(summary).toMatchObject({
      scanned: 60,
      selected: 50,
      emailed: 50,
      overflow: 10,
      errors: 0,
    });
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(50);
  });
});

describe("runPostMilestoneEmails · per-creator cap", () => {
  it("one creator with 4 qualifying posts gets 3 emails; the 4th defers", async () => {
    stubPosts([
      { id: "p-1", viewCount: 1_200_000, userId: "creator-1" },
      { id: "p-2", viewCount: 550_000, userId: "creator-1" },
      { id: "p-3", viewCount: 120_000, userId: "creator-1" },
      { id: "p-4", viewCount: 60_000, userId: "creator-1" },
      { id: "q-1", viewCount: 5_500, userId: "creator-2" },
    ]);
    const summary = await runPostMilestoneEmails();

    expect(summary).toMatchObject({
      scanned: 5,
      selected: 4,
      emailed: 4,
      overflow: 1,
      errors: 0,
    });
    const keys = mockEnqueueEmail.mock.calls.map((c) => c[0].messageKey);
    expect(keys).toEqual([
      "post-milestone:p-1:1000000",
      "post-milestone:p-2:500000",
      "post-milestone:p-3:100000",
      "post-milestone:q-1:5000",
    ]);
  });
});
