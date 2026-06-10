/**
 * Tests for the weekly creator performance check-in cron body:
 *  - a decline creator gets ONE coaching email with the weekly messageKey,
 *  - the messageKey is deterministic within an ISO week (outbox dedupe) and
 *    rolls over across weeks,
 *  - no email when nothing declined (surge-only creators stay quiet),
 *  - the `emailOnPerformance` opt-out short-circuits BEFORE any scan work,
 *  - enqueue failures are fail-soft per creator (the rest still send).
 *
 * Mock hygiene (per the trend-cron test learnings): vi.clearAllMocks does
 * NOT drain mockResolvedValueOnce queues, so the per-describe helpers fully
 * mockReset() every shared fn before queueing fixtures.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn(), groupBy: vi.fn(), findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({ recordAlert: mockRecordAlert }));

const mockEnqueueEmail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: mockEnqueueEmail }));

import { runCreatorPerformanceEmails } from "@/worker/creator-performance-emails";
import { utcDaysAgo } from "@/lib/alerts/creator-trends/evaluate";

const NOW = new Date("2026-06-10T06:15:00.000Z"); // ISO week 2026-W24

/** postedAt helper — `daysAgo` UTC days back, mid-day. */
function at(daysAgo: number, now: Date = NOW): Date {
  return new Date(utcDaysAgo(daysAgo, now).getTime() + 10 * 60 * 60 * 1000);
}

interface CreatorFixture {
  id: string;
  email: string | null;
  name?: string | null;
  emailOnPerformance?: boolean;
  /** "decline" → momentum decline fires; "surge" → wins only, no email. */
  shape: "decline" | "surge";
}

/**
 * FULL reset + fixture queueing for a set of creators. Decline creators get
 * prior-week 1,000 views vs recent-week 100 (MOMENTUM_DECLINE +
 * AVG_VIEWS_DECLINE); surge creators get 50 → 100 (MOMENTUM_SURGE only).
 */
function stubCreators(creators: CreatorFixture[], now: Date = NOW) {
  mockPrisma.user.findMany.mockReset();
  mockPrisma.connectedAccount.findMany.mockReset();
  mockPrisma.platformPost.findMany.mockReset();
  mockPrisma.platformPost.groupBy.mockReset();
  mockPrisma.platformPost.findFirst.mockReset();
  mockEnqueueEmail.mockReset();
  mockRecordAlert.mockReset();
  mockRecordAlert.mockResolvedValue(undefined);
  mockEnqueueEmail.mockResolvedValue({ outboxId: "ob-1", deduped: false });

  mockPrisma.user.findMany.mockResolvedValue(
    creators.map((c) => ({
      id: c.id,
      email: c.email,
      name: c.name ?? "Creator " + c.id,
      emailOnPerformance: c.emailOnPerformance ?? true,
    })),
  );
  mockPrisma.connectedAccount.findMany.mockResolvedValue(
    creators.map((c) => ({ id: `acc-${c.id}`, userId: c.id })),
  );
  mockPrisma.platformPost.findMany.mockResolvedValue(
    creators.flatMap((c) => [
      {
        id: `post-prior-${c.id}`,
        viewCount: c.shape === "decline" ? 1_000 : 50,
        likeCount: 0,
        commentCount: 0,
        postedAt: at(8, now),
        connectedAccount: { userId: c.id },
      },
      {
        id: `post-recent-${c.id}`,
        viewCount: 100,
        likeCount: 0,
        commentCount: 0,
        postedAt: at(1, now),
        connectedAccount: { userId: c.id },
      },
    ]),
  );
  mockPrisma.platformPost.groupBy.mockResolvedValue(
    creators.map((c) => ({
      connectedAccountId: `acc-${c.id}`,
      _count: { _all: 4 },
      _max: { postedAt: at(1, now) },
    })),
  );
  mockPrisma.platformPost.findFirst.mockResolvedValue({
    caption: "Latest reel",
    mediaUrl: "https://media.rippleugc.com/posts/p1.jpg",
    platform: "INSTAGRAM",
    viewCount: 100,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runCreatorPerformanceEmails · decline creators", () => {
  it("sends ONE coaching email with the weekly messageKey", async () => {
    stubCreators([
      { id: "creator-a", email: "a@x.com", name: "Alice", shape: "decline" },
    ]);
    const summary = await runCreatorPerformanceEmails(NOW);

    expect(summary).toMatchObject({
      creators: 1,
      emailed: 1,
      deduped: 0,
      optedOut: 0,
      errors: 0,
    });
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    const arg = mockEnqueueEmail.mock.calls[0][0];
    expect(arg.messageKey).toBe("creator-performance:creator-a:2026-W24");
    expect(arg.to).toBe("a@x.com");
    expect(arg.subject).toBe(
      "Your weekly performance check-in: time to bounce back",
    );
    expect(arg.html).toContain("Latest reel"); // the video card made it in
    expect(arg.html).toContain("Views dipped"); // momentum coaching chip
  });

  it("keys the SAME messageKey across re-runs within the ISO week (outbox dedupes)", async () => {
    stubCreators([
      { id: "creator-a", email: "a@x.com", shape: "decline" },
    ]);
    await runCreatorPerformanceEmails(NOW);

    // Saturday of the same ISO week — identical key, outbox reports dedupe.
    const saturday = new Date("2026-06-13T06:15:00.000Z");
    stubCreators(
      [{ id: "creator-a", email: "a@x.com", shape: "decline" }],
      saturday,
    );
    mockEnqueueEmail.mockResolvedValue({ outboxId: "ob-1", deduped: true });
    const second = await runCreatorPerformanceEmails(saturday);

    expect(second.emailed).toBe(0);
    expect(second.deduped).toBe(1);
    expect(mockEnqueueEmail.mock.calls[0][0].messageKey).toBe(
      "creator-performance:creator-a:2026-W24",
    );
  });

  it("rolls the messageKey over to the next ISO week", async () => {
    const nextMonday = new Date("2026-06-15T06:15:00.000Z");
    stubCreators(
      [{ id: "creator-a", email: "a@x.com", shape: "decline" }],
      nextMonday,
    );
    await runCreatorPerformanceEmails(nextMonday);
    expect(mockEnqueueEmail.mock.calls[0][0].messageKey).toBe(
      "creator-performance:creator-a:2026-W25",
    );
  });
});

describe("runCreatorPerformanceEmails · quiet paths", () => {
  it("sends NOTHING when no decline fired (surge-only creator)", async () => {
    stubCreators([
      { id: "creator-b", email: "b@x.com", shape: "surge" },
    ]);
    const summary = await runCreatorPerformanceEmails(NOW);

    expect(summary.emailed).toBe(0);
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
    // No declines → the video-card lookup never runs either.
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
  });

  it("honors the emailOnPerformance opt-out BEFORE any scan work", async () => {
    stubCreators([
      {
        id: "creator-a",
        email: "a@x.com",
        emailOnPerformance: false,
        shape: "decline",
      },
    ]);
    const summary = await runCreatorPerformanceEmails(NOW);

    expect(summary).toMatchObject({ creators: 1, emailed: 0, optedOut: 1 });
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
    // The whole batch was opted out — no post scan at all.
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("skips creators without an email address", async () => {
    stubCreators([{ id: "creator-a", email: null, shape: "decline" }]);
    const summary = await runCreatorPerformanceEmails(NOW);
    expect(summary).toMatchObject({ emailed: 0, optedOut: 1 });
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });
});

describe("runCreatorPerformanceEmails · fail-soft", () => {
  it("an enqueue failure never blocks the other creators", async () => {
    stubCreators([
      { id: "creator-a", email: "a@x.com", shape: "decline" },
      { id: "creator-c", email: "c@x.com", shape: "decline" },
    ]);
    mockEnqueueEmail
      .mockRejectedValueOnce(new Error("outbox exploded"))
      .mockResolvedValueOnce({ outboxId: "ob-2", deduped: false });

    const summary = await runCreatorPerformanceEmails(NOW);

    expect(summary.errors).toBe(1);
    expect(summary.emailed).toBe(1);
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(2);
    expect(mockEnqueueEmail.mock.calls[1][0].messageKey).toBe(
      "creator-performance:creator-c:2026-W24",
    );
  });

  it("a batch-level scan failure files a SystemAlert and the run completes", async () => {
    stubCreators([
      { id: "creator-a", email: "a@x.com", shape: "decline" },
    ]);
    mockPrisma.platformPost.findMany.mockReset();
    mockPrisma.platformPost.findMany.mockRejectedValue(
      new Error("scan exploded"),
    );

    const summary = await runCreatorPerformanceEmails(NOW);

    expect(summary.errors).toBe(1);
    expect(summary.emailed).toBe(0);
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0]).toMatchObject({
      severity: "ERROR",
      source: "cron/creator-performance-emails",
      code: "WORKER_UNHANDLED_ERROR",
    });
  });
});

describe("runCreatorPerformanceEmails · scan shape", () => {
  it("scans the community-style lens: no campaign scope, marked-irrelevant kept, money-free select", async () => {
    stubCreators([
      { id: "creator-a", email: "a@x.com", shape: "decline" },
    ]);
    await runCreatorPerformanceEmails(NOW);

    const arg = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.connectedAccount).not.toHaveProperty("campaign");
    expect(arg.where).not.toHaveProperty("markedIrrelevantAt");
    expect(arg.where.postedAt).toEqual({ gte: utcDaysAgo(34, NOW) });
    expect(Object.keys(arg.select).sort()).toEqual(
      [
        "id",
        "viewCount",
        "likeCount",
        "commentCount",
        "postedAt",
        "connectedAccount",
      ].sort(),
    );
  });
});
