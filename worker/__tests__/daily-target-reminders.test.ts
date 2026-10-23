/**
 * worker/daily-target-reminders.ts — the hourly local-time sweep. Prisma is
 * mocked; the counting, scope, money ladder and copy are the real modules.
 * Scope filters that live in the WHERE clause (switch off, bounced address,
 * archived / master / COMMUNITY deals, no live account) are proven on a real
 * database in __tests__/qa/daily-target/dt-01-count-and-scope.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, enqueueEmailMock, inAppMock, outbox } = vi.hoisted(() => ({
  prismaMock: {
    campaign: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
    emailOutbox: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn() },
    scheduledPost: { findMany: vi.fn() },
  },
  enqueueEmailMock: vi.fn(),
  inAppMock: vi.fn(),
  outbox: new Set<string>(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: enqueueEmailMock }));
vi.mock("@/lib/notification-service", () => ({ createInAppNotification: inAppMock }));
vi.mock("@/lib/finances/platform-rate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/finances/platform-rate")>()),
  getPlatformAvgPerVideo: vi.fn(async () => 20),
}));

import { runDailyTargetReminders } from "@/worker/daily-target-reminders";

const PAID = {
  plan: "MAX",
  stripeSubscriptionId: "sub_1",
  trialEndsAt: null,
  trialDecisionMade: true,
  creatorTrialAcceptedAt: null,
  creatorTrialCompletedAt: null,
  creatorTrialGrantedAt: null,
  scheduledPosts: [],
  adminRole: "USER",
  planExpiresAt: null,
  isCoachingAccount: false,
};
const user = (id: string, timezone: string | null, over: Record<string, unknown> = {}) => ({
  ...PAID, id, email: `${id}@qa.local`, name: "Mia", timezone, driveWatchFolders: [], ...over,
});
const deal = (id: string, userId: string, dailyVideos: number, paymentPerVideo: number, over: Record<string, unknown> = {}) => ({
  id, name: `Deal ${id}`, userId, brandId: null, dailyVideos, createdAt: new Date("2026-09-01T00:00:00Z"),
  paymentPerVideo, retainerEnabled: false, retainerAmount: null, ...over,
});
/** A synced video on `campaignId`'s account at `at`. */
const video = (id: string, campaignId: string, at: string) => ({
  id, platform: "TIKTOK", platformPostId: id, permalinkUrl: null, connectedAccountId: `acc-${campaignId}`,
  viewCount: 10, postedAt: new Date(at), excludeFromEarnings: false, markedIrrelevantAt: null,
  manualEarningsOverride: null, paymentPerVideoSnapshot: null, unifiedVideoLink: null,
  connectedAccount: { campaignId },
});

let campaigns: ReturnType<typeof deal>[] = [];
let users: ReturnType<typeof user>[] = [];
let videos: ReturnType<typeof video>[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  outbox.clear();
  campaigns = [deal("a", "u1", 2, 30), deal("b", "u1", 1, 0)];
  users = [user("u1", "America/New_York")];
  videos = [];
  prismaMock.campaign.findMany.mockImplementation(async () => campaigns);
  prismaMock.user.findMany.mockImplementation(async () => users);
  prismaMock.emailOutbox.findMany.mockImplementation(async ({ where }: { where: { messageKey: { in: string[] } } }) =>
    where.messageKey.in.filter((k) => outbox.has(k)).map((messageKey) => ({ messageKey })),
  );
  // The count read has a postedAt window; the money read (all-time) does not.
  prismaMock.platformPost.findMany.mockImplementation(async ({ where }: { where: { postedAt: { gte?: Date } } }) =>
    where.postedAt.gte ? videos : [],
  );
  prismaMock.scheduledPost.findMany.mockResolvedValue([]);
  enqueueEmailMock.mockImplementation(async ({ messageKey }: { messageKey: string }) => {
    const deduped = outbox.has(messageKey);
    outbox.add(messageKey);
    return { outboxId: messageKey, deduped };
  });
  inAppMock.mockResolvedValue({ ok: true, deduped: false });
});

const emails = () => enqueueEmailMock.mock.calls.map((c) => c[0] as { messageKey: string; subject: string; html: string; to: string });

describe("08:00 local — one plan email for every UGC deal", () => {
  it("sends one email, no inbox row, keyed by creator + local day + slot", async () => {
    await runDailyTargetReminders(new Date("2026-10-22T12:00:00Z")); // 08:00 EDT
    expect(emails()).toHaveLength(1);
    const [e] = emails();
    expect(e.messageKey).toBe("daily-target:u1:2026-10-22:MORNING");
    expect(e.to).toBe("u1@qa.local");
    expect(e.subject).toBe("Today: 3 videos across 2 UGC deals");
    expect(e.html).toContain("2 videos · worth ~$60"); // deal a: its own pay terms
    expect(e.html).toContain("1 video · worth ~$20"); // deal b: Ripple's average
    expect(e.html).toContain("Open Auto Poster");
    expect(e.html).not.toMatch(/campaign/i);
    expect(inAppMock).not.toHaveBeenCalled();
  });

  it("two ticks in the same hour send once", async () => {
    await runDailyTargetReminders(new Date("2026-10-22T12:00:00Z"));
    await runDailyTargetReminders(new Date("2026-10-22T12:20:00Z"));
    expect(emails()).toHaveLength(1);
  });

  it("catches up one missed tick (09:00) but never sends later (10:00)", async () => {
    await runDailyTargetReminders(new Date("2026-10-22T14:00:00Z")); // 10:00 EDT
    expect(emails()).toHaveLength(0);
    await runDailyTargetReminders(new Date("2026-10-22T13:00:00Z")); // 09:00 EDT
    expect(emails().map((e) => e.messageKey)).toEqual(["daily-target:u1:2026-10-22:MORNING"]);
  });

  it("skips the email when every deal is already done", async () => {
    videos = [video("v1", "a", "2026-10-22T11:00:00Z"), video("v2", "a", "2026-10-22T11:30:00Z"), video("v3", "b", "2026-10-22T11:40:00Z")];
    await runDailyTargetReminders(new Date("2026-10-22T12:00:00Z"));
    expect(emails()).toHaveLength(0);
  });

  it("lists only deals still owed, with what is already done", async () => {
    videos = [video("v1", "a", "2026-10-22T11:00:00Z"), video("v3", "b", "2026-10-22T11:40:00Z")];
    await runDailyTargetReminders(new Date("2026-10-22T12:00:00Z"));
    const [e] = emails();
    expect(e.subject).toBe("Today: 1 video across 1 UGC deal");
    expect(e.html).toContain("2 videos · 1 done · worth ~$60");
    expect(e.html).not.toContain("Deal b");
  });
});

describe("14:00 / 19:00 local — one nudge when a deal is still short", () => {
  it("writes ONE inbox row and ONE email listing the short deals", async () => {
    videos = [video("v1", "a", "2026-10-22T13:00:00Z")];
    await runDailyTargetReminders(new Date("2026-10-22T18:00:00Z")); // 14:00 EDT
    expect(inAppMock).toHaveBeenCalledTimes(1);
    const row = inAppMock.mock.calls[0][0];
    expect(row).toMatchObject({
      userId: "u1",
      type: "DAILY_TARGET_BEHIND",
      linkUrl: "/posts/create",
      dedupeKey: "daily-target:u1:2026-10-22:CHECK_1",
      title: "2 UGC deals still need videos today",
    });
    expect(row.body).toBe("Deal a: 1 of 2 · post 1 more or lose ~$30; Deal b: 0 of 1 · post 1 more or lose ~$20");
    expect(emails().map((e) => e.messageKey)).toEqual(["daily-target:u1:2026-10-22:CHECK_1"]);
    expect(emails()[0].subject).toBe(row.title);
  });

  it("the 19:00 check is its own slot", async () => {
    await runDailyTargetReminders(new Date("2026-10-22T23:00:00Z")); // 19:00 EDT
    expect(emails().map((e) => e.messageKey)).toEqual(["daily-target:u1:2026-10-22:CHECK_2"]);
  });

  it("sends nothing when no deal is short", async () => {
    videos = [video("v1", "a", "2026-10-22T13:00:00Z"), video("v2", "a", "2026-10-22T14:00:00Z"), video("v3", "b", "2026-10-22T15:00:00Z")];
    await runDailyTargetReminders(new Date("2026-10-22T18:00:00Z"));
    expect(inAppMock).not.toHaveBeenCalled();
    expect(emails()).toHaveLength(0);
  });

  it("counts a post scheduled for later today as done", async () => {
    videos = [video("v1", "a", "2026-10-22T13:00:00Z"), video("v3", "b", "2026-10-22T15:00:00Z")];
    prismaMock.scheduledPost.findMany.mockResolvedValue([
      { campaignId: "a", status: "SCHEDULED", scheduledAt: new Date("2026-10-23T01:00:00Z"), targets: [{ connectedAccountId: "acc-a", platformPostId: null, publishedAt: null, platformPost: null, facebookCrosspostPlatformPost: null }] },
    ]);
    await runDailyTargetReminders(new Date("2026-10-22T18:00:00Z"));
    expect(emails()).toHaveLength(0);
  });
});

describe("scope and local time", () => {
  it("runs each creator's slot on their own clock", async () => {
    campaigns = [deal("a", "la", 1, 10), deal("b", "tokyo", 1, 10)];
    users = [user("la", "America/Los_Angeles"), user("tokyo", "Asia/Tokyo")];
    await runDailyTargetReminders(new Date("2026-10-22T23:00:00Z")); // LA 16:00, Tokyo 08:00 next day
    expect(emails().map((e) => e.messageKey)).toEqual(["daily-target:tokyo:2026-10-23:MORNING"]);
  });

  it("falls back to the Drive folder's zone when the browser's is unknown", async () => {
    users = [user("u1", null, { driveWatchFolders: [{ timezone: "Asia/Tokyo" }] })];
    await runDailyTargetReminders(new Date("2026-10-22T23:00:00Z"));
    expect(emails().map((e) => e.messageKey)).toEqual(["daily-target:u1:2026-10-23:MORNING"]);
  });

  it("skips a creator the plan walls off from posting", async () => {
    users = [user("u1", "America/New_York", { plan: "FREE", stripeSubscriptionId: null })];
    await runDailyTargetReminders(new Date("2026-10-22T12:00:00Z"));
    expect(emails()).toHaveLength(0);
  });

  it("does not owe a deal on the day it was joined", async () => {
    campaigns = [deal("a", "u1", 2, 30, { createdAt: new Date("2026-10-22T05:00:00Z") })];
    await runDailyTargetReminders(new Date("2026-10-22T12:00:00Z"));
    expect(emails()).toHaveLength(0);
  });

  it("skips the org-root brand row", async () => {
    campaigns = [deal("a", "u1", 2, 30, { brandId: "u1" })];
    await runDailyTargetReminders(new Date("2026-10-22T12:00:00Z"));
    expect(emails()).toHaveLength(0);
  });

  it("asks the database only for creators with the switch on and a deliverable address", async () => {
    await runDailyTargetReminders(new Date("2026-10-22T12:00:00Z"));
    expect(prismaMock.campaign.findMany.mock.calls[0][0].where.user).toEqual({ emailOnDailyTarget: true, emailDeliveryStatus: "ok" });
  });
});
