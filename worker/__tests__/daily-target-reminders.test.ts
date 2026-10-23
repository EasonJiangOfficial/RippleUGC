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
    notification: { findMany: vi.fn(), deleteMany: vi.fn(), update: vi.fn() },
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

import { DAILY_TARGET_SENDS_PER_RUN_CAP, resetDailyTargetDecided, runDailyTargetReminders } from "@/worker/daily-target-reminders";
import { renderDailyTargetForSend, resetDailyTargetRateMemo } from "@/lib/targets/daily-target-reminders";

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
let bell: { id: string; userId: string; dedupeKey: string | null; title?: string; body?: string }[] = [];
const bellRow = (day: string, slot: string, userId = "u1", text: { title?: string; body?: string } = {}) => ({ id: `n-${day}-${slot}`, userId, dedupeKey: `daily-target:${userId}:${day}:${slot}`, ...text });
/** The money read is the platformPost read with no postedAt lower bound. */
const moneyReads = () =>
  prismaMock.platformPost.findMany.mock.calls.filter((c) => !(c[0] as { where: { postedAt: { gte?: Date } } }).where.postedAt.gte).length;

beforeEach(() => {
  vi.clearAllMocks();
  resetDailyTargetRateMemo();
  resetDailyTargetDecided();
  outbox.clear();
  bell = [];
  prismaMock.notification.findMany.mockImplementation(async () => bell);
  prismaMock.notification.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.notification.update.mockResolvedValue({});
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
    expect(e.subject).toBe("2 UGC deals need videos today");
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

  it("lists only deals still owed, each with what is still to post", async () => {
    videos = [video("v1", "a", "2026-10-22T11:00:00Z"), video("v3", "b", "2026-10-22T11:40:00Z")];
    await runDailyTargetReminders(new Date("2026-10-22T12:00:00Z"));
    const [e] = emails();
    // One count per row, and the subject says only how many deals: no number twice.
    expect(e.subject).toBe("1 UGC deal needs a video today");
    expect(e.html).toContain("1 video · worth ~$30");
    expect(e.html).not.toContain("done");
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
    expect(row.body).toBe("Deal a: 1 more or lose ~$30 · Deal b: 1 more or lose ~$20");
    expect(emails().map((e) => e.messageKey)).toEqual(["daily-target:u1:2026-10-22:CHECK_1"]);
    expect(emails()[0].subject).toBe(row.title);
  });

  it("the 19:00 check is its own slot", async () => {
    await runDailyTargetReminders(new Date("2026-10-22T23:00:00Z")); // 19:00 EDT
    expect(emails().map((e) => e.messageKey)).toEqual(["daily-target:u1:2026-10-22:CHECK_2"]);
  });

  it("a check that found nothing short at 14:00 is decided: the 15:00 grace tick does not re-ask", async () => {
    videos = [video("v1", "a", "2026-10-22T13:00:00Z"), video("v2", "a", "2026-10-22T14:00:00Z"), video("v3", "b", "2026-10-22T15:00:00Z")];
    await runDailyTargetReminders(new Date("2026-10-22T18:00:00Z")); // 14:00 EDT: all done
    videos = videos.slice(1); // a counted post fell out (failed / removed)
    await runDailyTargetReminders(new Date("2026-10-22T19:00:00Z")); // 15:00 EDT
    expect(emails()).toHaveLength(0);
    expect(inAppMock).not.toHaveBeenCalled();
    await runDailyTargetReminders(new Date("2026-10-22T23:00:00Z")); // 19:00 EDT: the next check speaks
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

describe("the bell holds one current row", () => {
  it("the bell body names the two biggest deals, short names, no '+N more' (the title counts them)", async () => {
    campaigns = [
      deal("a", "u1", 3, 40, { name: "Acme Hydration Super Long Deal Name" }),
      deal("b", "u1", 1, 65),
      deal("c", "u1", 1, 20),
      deal("d", "u1", 1, 10),
    ];
    await runDailyTargetReminders(new Date("2026-10-22T18:00:00Z"));
    const row = inAppMock.mock.calls[0][0];
    expect(row.title).toBe("4 UGC deals still need videos today");
    expect(row.body).toBe("Acme Hydration Supe…: 3 more or lose ~$120 · Deal b: 1 more or lose ~$65");
    // The email still lists every deal, full names.
    expect(emails()[0].html).toContain("Acme Hydration Super Long Deal Name");
    expect(emails()[0].html).toContain("Deal d");
  });

  it("the 7 PM row replaces the 2 PM row", async () => {
    bell = [bellRow("2026-10-22", "CHECK_1")];
    await runDailyTargetReminders(new Date("2026-10-22T23:00:00Z")); // 19:00 EDT
    expect(inAppMock.mock.calls[0][0].dedupeKey).toBe("daily-target:u1:2026-10-22:CHECK_2");
    expect(prismaMock.notification.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["n-2026-10-22-CHECK_1"] } } });
  });

  it("clears the row within the hour once the creator catches up", async () => {
    outbox.add("daily-target:u1:2026-10-22:CHECK_1"); // the 14:00 email already went
    bell = [bellRow("2026-10-22", "CHECK_1")];
    videos = [video("v1", "a", "2026-10-22T18:30:00Z"), video("v2", "a", "2026-10-22T18:40:00Z"), video("v3", "b", "2026-10-22T18:50:00Z")];
    const summary = await runDailyTargetReminders(new Date("2026-10-22T20:00:00Z")); // 16:00 EDT, no slot due
    expect(summary.cleared).toBe(1);
    expect(prismaMock.notification.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["n-2026-10-22-CHECK_1"] } } });
    expect(emails()).toHaveLength(0);
  });

  it("keeps today's row while the creator is still behind", async () => {
    outbox.add("daily-target:u1:2026-10-22:CHECK_1");
    bell = [bellRow("2026-10-22", "CHECK_1", "u1", {
      title: "2 UGC deals still need videos today",
      body: "Deal a: 2 more or lose ~$60 · Deal b: 1 more or lose ~$20",
    })];
    await runDailyTargetReminders(new Date("2026-10-22T19:00:00Z")); // 15:00 EDT, grace tick, email already sent
    expect(prismaMock.notification.deleteMany).not.toHaveBeenCalled();
    expect(inAppMock).not.toHaveBeenCalled();
    expect(prismaMock.notification.update).not.toHaveBeenCalled(); // already says what is owed
  });

  it("rewrites a kept row after a partial catch-up: no stale '2 more'", async () => {
    outbox.add("daily-target:u1:2026-10-22:CHECK_1");
    bell = [bellRow("2026-10-22", "CHECK_1", "u1", {
      title: "2 UGC deals still need videos today",
      body: "Deal a: 2 more or lose ~$60 · Deal b: 1 more or lose ~$20",
    })];
    videos = [video("v1", "a", "2026-10-22T18:30:00Z"), video("v2", "a", "2026-10-22T18:40:00Z")]; // deal a done
    await runDailyTargetReminders(new Date("2026-10-22T20:00:00Z")); // 16:00 EDT, no slot due
    expect(prismaMock.notification.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.notification.update).toHaveBeenCalledWith({
      where: { id: "n-2026-10-22-CHECK_1" },
      data: { title: "1 UGC deal still needs a video today", body: "Deal b: 1 more or lose ~$20" },
    });
  });

  it("clears the row of a creator who left scope (switch off, unsubscribed, bounced, walled)", async () => {
    campaigns = []; // the scope read now finds nobody
    bell = [bellRow("2026-10-22", "CHECK_1")];
    const summary = await runDailyTargetReminders(new Date("2026-10-22T18:30:00Z"));
    expect(summary.cleared).toBe(1);
    expect(prismaMock.notification.findMany.mock.calls[0][0].where).toEqual({ type: "DAILY_TARGET_BEHIND" });
    expect(prismaMock.notification.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["n-2026-10-22-CHECK_1"] } } });
  });

  it("the morning clears yesterday's row (it said 'today')", async () => {
    bell = [bellRow("2026-10-21", "CHECK_2")];
    await runDailyTargetReminders(new Date("2026-10-22T12:00:00Z"));
    expect(prismaMock.notification.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["n-2026-10-21-CHECK_2"] } } });
  });
});

describe("send time", () => {
  it("drops a retry that lands past the slot's grace hour", async () => {
    const key = "daily-target:u1:2026-10-22:CHECK_1";
    expect(await renderDailyTargetForSend(key, "u1@qa.local", new Date("2026-10-22T20:05:00Z"))).toEqual({ skip: "daily-target-stale" }); // 16:05 EDT
    expect(await renderDailyTargetForSend(key, "u1@qa.local", new Date("2026-10-22T19:30:00Z"))).toHaveProperty("subject"); // 15:30 EDT
  });

  it("prices each deal-day once, not once per tick or per email", async () => {
    await runDailyTargetReminders(new Date("2026-10-22T18:00:00Z"));
    expect(moneyReads()).toBe(1);
    const key = "daily-target:u1:2026-10-22:CHECK_1";
    const fresh = await renderDailyTargetForSend(key, "u1@qa.local", new Date("2026-10-22T18:01:00Z"));
    expect(fresh).toHaveProperty("subject");
    expect(moneyReads()).toBe(1); // the send-time render reused the sweep's rates
    await renderDailyTargetForSend(key, "u1@qa.local", new Date("2026-10-22T19:30:00Z"));
    await runDailyTargetReminders(new Date("2026-10-22T23:00:00Z")); // the 7 PM check, same day
    expect(moneyReads()).toBe(1);
    await runDailyTargetReminders(new Date("2026-10-23T12:00:00Z")); // the next morning: a new deal-day
    expect(moneyReads()).toBe(2);
  });
});

describe("per-run cap", () => {
  it("says how many creators it deferred instead of dropping them silently", async () => {
    const n = DAILY_TARGET_SENDS_PER_RUN_CAP + 1;
    users = Array.from({ length: n }, (_, i) => user(`c${i}`, "America/New_York"));
    campaigns = users.map((u) => deal(`d-${u.id}`, u.id, 1, 10));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const summary = await runDailyTargetReminders(new Date("2026-10-22T12:00:00Z"));
    expect(summary).toMatchObject({ due: n, emails: DAILY_TARGET_SENDS_PER_RUN_CAP, deferred: 1 });
    expect(warn.mock.calls.flat().join(" ")).toMatch(/1 creator\(s\) deferred/);
    warn.mockRestore();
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
