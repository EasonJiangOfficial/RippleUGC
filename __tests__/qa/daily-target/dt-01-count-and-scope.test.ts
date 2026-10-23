/**
 * Daily video target reminders against a REAL database (owner 2026-10-22).
 *
 *   QA_LANE=<lane> QA_PORT=3100 scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/daily-target
 *
 * Proves the parts a mocked Prisma cannot: the WHERE clauses. What counts as a
 * video done today (and what never does: empty planner rows, drafts, failed /
 * cancelled / pending posts, images, disconnected accounts, yesterday), who is
 * in scope (switch, bounce, plan wall, archived / master / COMMUNITY / org-root
 * deals, no live account, joined today), the sweep's idempotency, the outbox's
 * send-time recheck, and the Discord rundown's "left today" after its own
 * planner rows are generated.
 *
 * Clock: 2026-10-22 18:00 UTC = 14:00 in New York (CHECK_1). The NY day is
 * [04:00Z, next 04:00Z); every seeded "today" time also sits inside the UTC
 * day so the Discord rundown (UTC window) sees the same rows.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { countDoneByDeal, zonedDayWindow } from "@/lib/targets/daily-target";
import { loadCreatorDays } from "@/lib/targets/daily-target-reminders";
import { runDailyTargetReminders } from "@/worker/daily-target-reminders";
import { drainOutbox } from "@/lib/email/outbox";
import { buildCreatorDigest, prepareCreatorForDigest } from "@/lib/community/discord-digest";
import type { EmailProvider } from "@/lib/email/providers";

const P = "qa-dt01";
const NOW = new Date("2026-10-22T18:00:00Z");
const TODAY = (h: number, m = 0) => new Date(Date.UTC(2026, 9, 22, h, m)); // UTC hour on Oct 22
const NY = zonedDayWindow("2026-10-22", "America/New_York");
const JOINED = new Date("2026-09-01T00:00:00Z");

const id = (s: string) => `${P}-${s}`;
const PAID = { plan: "MAX" as const, stripeSubscriptionId: "sub_qa_dt01", trialDecisionMade: true };
const CREATORS = ["creator", "off", "bounced", "walled"].map(id);
const ORGS = ["community", "brand"].map(id);

async function wipe() {
  const users = [...CREATORS, ...ORGS];
  await prisma.emailOutbox.deleteMany({ where: { messageKey: { startsWith: `daily-target:${P}` } } });
  await prisma.notification.deleteMany({ where: { userId: { in: users } } });
  await prisma.unifiedVideo.deleteMany({ where: { userId: { in: users } } });
  await prisma.scheduledPost.deleteMany({ where: { userId: { in: users } } });
  await prisma.platformPost.deleteMany({ where: { connectedAccount: { userId: { in: users } } } });
  await prisma.connectedAccount.deleteMany({ where: { userId: { in: users } } });
  await prisma.video.deleteMany({ where: { userId: { in: users } } });
  await prisma.campaign.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
}

async function account(key: string, userId: string, campaignId: string, platform: "TIKTOK" | "INSTAGRAM", disconnected = false) {
  return prisma.connectedAccount.create({
    data: {
      id: id(key), userId, platform, platformUserId: id(key), username: id(key), accessToken: "", campaignId,
      ...(disconnected ? { disconnectedAt: TODAY(1) } : {}),
    },
  });
}
let n = 0;
async function synced(accountId: string, postedAt: Date, over: Record<string, unknown> = {}) {
  n++;
  return prisma.platformPost.create({
    data: { id: id(`pp${n}`), connectedAccountId: id(accountId), platformPostId: id(`pid${n}`), platform: "TIKTOK", mediaType: "VIDEO", postedAt, ...over },
  });
}
async function ripple(key: string, campaignId: string, status: string, scheduledAt: Date, opts: { video?: boolean; targetAccount?: string; platformPostId?: string; publishedAt?: Date } = {}) {
  const post = await prisma.scheduledPost.create({
    data: {
      id: id(key), userId: id("creator"), campaignId: id(campaignId), description: key, scheduledAt,
      status: status as never, videoId: opts.video === false ? null : id("video"),
    },
  });
  if (opts.targetAccount) {
    await prisma.postTarget.create({
      data: {
        id: id(`${key}-t`), scheduledPostId: post.id, connectedAccountId: id(opts.targetAccount), status: status as never,
        platformPostId: opts.platformPostId ?? null, publishedAt: opts.publishedAt ?? null,
      },
    });
  }
  return post;
}

beforeAll(async () => {
  await wipe();
  await prisma.user.createMany({
    data: [
      { id: id("creator"), email: `${P}-creator@qa.local`, name: "Mia", timezone: "America/New_York", ...PAID },
      { id: id("off"), email: `${P}-off@qa.local`, emailOnDailyTarget: false, timezone: "America/New_York", ...PAID },
      { id: id("bounced"), email: `${P}-bounced@qa.local`, emailDeliveryStatus: "bounced", timezone: "America/New_York", ...PAID },
      { id: id("walled"), email: `${P}-walled@qa.local`, plan: "FREE", timezone: "America/New_York" },
      { id: id("community"), email: `${P}-community@qa.local`, role: "BRAND", orgType: "COMMUNITY" },
      { id: id("brand"), email: `${P}-brand@qa.local`, role: "BRAND", orgType: "BRAND" },
    ],
  });
  const c = (key: string, userId: string, data: Record<string, unknown> = {}) => ({
    id: id(key), userId, name: `Deal ${key}`, dailyVideos: 1, createdAt: JOINED, ...data,
  });
  await prisma.campaign.createMany({
    data: [
      c("A", id("creator"), { dailyVideos: 3, paymentPerVideo: 25, brandId: id("brand") }),
      c("B", id("creator")),
      c("archived", id("creator"), { archivedAt: TODAY(1) }),
      c("master", id("creator"), { isMaster: true }),
      c("community", id("creator"), { brandId: id("community") }),
      c("orgroot", id("creator"), { brandId: id("creator") }),
      c("noaccount", id("creator")),
      c("disconnected", id("creator")),
      c("joinedtoday", id("creator"), { createdAt: TODAY(5) }),
      c("paused", id("creator"), { dailyVideos: 0 }),
      c("off", id("off")),
      c("bounced", id("bounced")),
      c("walled", id("walled")),
    ],
  });
  await prisma.video.create({ data: { id: id("video"), userId: id("creator"), filename: "v.mp4", storagePath: `${P}/v.mp4`, sizeBytes: BigInt(1), mimeType: "video/mp4" } });
  await account("accA", id("creator"), id("A"), "TIKTOK");
  await account("accA-ig", id("creator"), id("A"), "INSTAGRAM");
  await account("accA-old", id("creator"), id("A"), "TIKTOK", true);
  await account("accB", id("creator"), id("B"), "TIKTOK");
  for (const k of ["archived", "master", "community", "orgroot", "joinedtoday", "paused"]) await account(`acc-${k}`, id("creator"), id(k), "TIKTOK");
  await account("acc-disconnected", id("creator"), id("disconnected"), "TIKTOK", true);
  for (const k of ["off", "bounced", "walled"]) await account(`acc-${k}`, id(k), id(k), "TIKTOK");

  // Deal A, counted: one posted video; one video cross-posted to TikTok +
  // Instagram (one UnifiedVideo group); one Ripple post with a video scheduled
  // for later today; one Ripple post that published AND synced (once).
  await synced("accA", TODAY(14));
  const tt = await synced("accA", TODAY(15));
  const ig = await synced("accA-ig", TODAY(15, 5), { platform: "INSTAGRAM" });
  await prisma.unifiedVideo.create({
    data: { id: id("uv"), userId: id("creator"), links: { create: [{ platformPostId: tt.id }, { platformPostId: ig.id }] } },
  });
  await ripple("later", "A", "SCHEDULED", TODAY(22), { targetAccount: "accA" });
  const pub = await ripple("published", "A", "PUBLISHED", TODAY(16), { targetAccount: "accA", platformPostId: "native-1", publishedAt: TODAY(16) });
  await synced("accA", TODAY(16), { platformPostId: "native-1", scheduledPostTargetId: `${pub.id}-t` });
  // Deal A, NOT counted.
  await synced("accA", TODAY(14), { mediaType: "IMAGE" });
  await synced("accA-old", TODAY(14)); // disconnected account
  await synced("accA", TODAY(3)); // 23:00 yesterday in New York
  await ripple("shell", "A", "SCHEDULED", TODAY(20), { video: false }); // empty planner row
  await ripple("draft-no-target", "A", "SCHEDULED", TODAY(20)); // a video but no account picked
  for (const s of ["FAILED", "CANCELLED", "PENDING_APPROVAL", "REJECTED"]) await ripple(`st-${s}`, "A", s, TODAY(20), { targetAccount: "accA" });
});

afterAll(async () => {
  await wipe();
});

describe("what counts as a video done today", () => {
  it("deal A: posted + cross-posted once + scheduled later + published-and-synced once = 4; deal B: 0", async () => {
    const done = await countDoneByDeal(
      [
        { id: id("A"), ...NY },
        { id: id("B"), ...NY },
      ],
      NOW,
    );
    expect(Object.fromEntries(done)).toEqual({ [id("A")]: 4, [id("B")]: 0 });
  });
});

describe("who is in scope", () => {
  it("only the paid, opted-in, deliverable creator, and only their two owed deals", async () => {
    const days = await loadCreatorDays(NOW, CREATORS);
    expect(days.map((d) => d.userId)).toEqual([id("creator")]);
    const [creator] = days;
    expect(creator.deals.map((d) => d.id).sort()).toEqual([id("A"), id("B")]);
    expect({ day: creator.day, hour: creator.hour, timeZone: creator.timeZone }).toEqual({
      day: "2026-10-22",
      hour: 14,
      timeZone: "America/New_York",
    });
  });
});

describe("the 14:00 check, end to end", () => {
  it("one inbox row + one email for the short deal; a second tick adds nothing", async () => {
    await runDailyTargetReminders(NOW);
    await runDailyTargetReminders(new Date(NOW.getTime() + 10 * 60_000));
    const key = `daily-target:${id("creator")}:2026-10-22:CHECK_1`;
    const rows = await prisma.notification.findMany({ where: { userId: id("creator") } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "DAILY_TARGET_BEHIND", dedupeKey: key, linkUrl: "/posts/create", title: "1 UGC deal still needs a video today" });
    expect(rows[0].body).toMatch(/^Deal B: 1 more or lose ~\$\d/);
    const mail = await prisma.emailOutbox.findMany({ where: { messageKey: { startsWith: `daily-target:${P}` } } });
    expect(mail.map((m) => m.messageKey)).toEqual([key]);
    for (const u of ["off", "bounced", "walled"]) {
      expect(await prisma.notification.count({ where: { userId: id(u) } })).toBe(0);
    }
  });

  it("the outbox drops the email at send time once the creator has caught up", async () => {
    await synced("accB", TODAY(18, 30));
    const provider: EmailProvider = { name: "resend", send: async () => ({ status: "sent", providerMessageId: "x" }) };
    // The outbox re-checks on the wall clock: pin it to 14:40 New York, inside
    // CHECK_1's hour, or the row is (correctly) "daily-target-stale".
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-22T18:40:00Z"));
    try {
      await drainOutbox({ providers: [provider] });
    } finally {
      vi.useRealTimers();
    }
    const [row] = await prisma.emailOutbox.findMany({ where: { messageKey: { startsWith: `daily-target:${P}` } } });
    expect({ status: row.status, lastError: row.lastError }).toEqual({ status: "FAILED", lastError: "target-met" });
  });

  it("the next tick takes the 2 PM row out of the bell: it is no longer true", async () => {
    const summary = await runDailyTargetReminders(new Date("2026-10-22T19:00:00Z")); // 15:00 New York
    expect(summary.cleared).toBe(1);
    expect(await prisma.notification.count({ where: { userId: id("creator") } })).toBe(0);
  });

  it("a creator who turned the reminders off loses the nag on the next tick", async () => {
    await prisma.notification.create({
      data: {
        userId: id("off"), type: "DAILY_TARGET_BEHIND", title: "1 UGC deal still needs a video today", body: "Deal off: 1 more",
        dedupeKey: `daily-target:${id("off")}:2026-10-22:CHECK_1`,
      },
    });
    await runDailyTargetReminders(new Date("2026-10-22T20:00:00Z")); // 16:00 New York, no slot due
    expect(await prisma.notification.count({ where: { userId: id("off") } })).toBe(0);
  });
});

describe("Discord rundown — videos left today", () => {
  it("still says what is left after the rundown generates its own empty planner rows", async () => {
    await prisma.platformPost.deleteMany({ where: { connectedAccountId: id("accB") } });
    await prepareCreatorForDigest(id("creator"), NOW);
    expect(await prisma.scheduledPost.count({ where: { campaignId: id("B"), videoId: null } })).toBeGreaterThan(0);
    const digest = await buildCreatorDigest({ brandId: id("brand"), creatorId: id("creator"), now: NOW });
    const deals = Object.fromEntries(digest.videosTodayByBrand.flatMap((g) => g.campaigns.map((c) => [c.name, `${c.dueToday} of ${c.dailyTarget}`])));
    expect(deals["Deal B"]).toBe("1 of 1");
    expect(deals["Deal A"]).toBe("0 of 3");
  });
});
