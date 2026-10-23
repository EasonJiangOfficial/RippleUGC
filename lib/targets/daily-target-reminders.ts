/**
 * Daily video target reminders — who gets one, and what it says.
 *
 * Owner 2026-10-22: one email at the start of each creator's day for all their
 * UGC deals; then two checks (2 PM and 7 PM, their local time) that notify on
 * Ripple and by email when a deal is still short. Active posters, on by
 * default; one switch (User.emailOnDailyTarget) covers all three.
 *
 * Driven by worker/daily-target-reminders.ts (hourly) and re-run by the outbox
 * at send time (lib/email/outbox.ts) so a creator who caught up is not nagged.
 * Money is display only: never written to a payout or ledger.
 */
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";
import {
  PAYABLE_WHERE,
  RATE_SELECT,
  getPlatformAvgPerVideo,
  sumPayByKey,
  type RateRow,
} from "@/lib/finances/platform-rate";
import { lossRateLadder, type PayCell } from "@/lib/finances/earnings-calendar";
import { POSTING_WALL_SELECT, postingWallReason } from "@/lib/plan";
import { toNum, toNumOrNull } from "@/lib/money";
import { countDoneByDeal, resolveTimeZone, zonedClock, zonedDayWindow } from "@/lib/targets/daily-target";
import { buildDailyTargetCheck, buildDailyTargetMorning, type DealLine } from "@/lib/email/daily-target";
import { dailyTargetUnsubscribe } from "@/lib/email/unsubscribe";

export type DailyTargetSlot = "MORNING" | "CHECK_1" | "CHECK_2";

/** Local send hours (owner: the morning plan, then "2 checks: 2 PM and 7 PM"). */
export const SLOT_HOURS: Record<DailyTargetSlot, number> = { MORNING: 8, CHECK_1: 14, CHECK_2: 19 };

/**
 * The slot due at local `hour`: its own hour, or the hour after (one missed
 * tick of the hourly cron). Anything later is skipped, never sent late.
 */
export function dueSlot(hour: number): DailyTargetSlot | null {
  for (const slot of Object.keys(SLOT_HOURS) as DailyTargetSlot[]) {
    if (hour === SLOT_HOURS[slot] || hour === SLOT_HOURS[slot] + 1) return slot;
  }
  return null;
}

/** Outbox messageKey AND inbox dedupeKey: one per (creator, local day, slot). */
export function dailyTargetKey(userId: string, day: string, slot: DailyTargetSlot): string {
  return `daily-target:${userId}:${day}:${slot}`;
}

export function parseDailyTargetKey(key: string): { userId: string; day: string; slot: DailyTargetSlot } | null {
  const [prefix, userId, day, slot] = key.split(":");
  if (prefix !== "daily-target" || !userId || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? "")) return null;
  return slot && slot in SLOT_HOURS ? { userId, day, slot: slot as DailyTargetSlot } : null;
}

interface DealTerms {
  id: string;
  name: string;
  dailyVideos: number;
  createdAt: Date;
  paymentPerVideo: number;
  retainerEnabled: boolean;
  retainerAmount: number | null;
}

/** One in-scope creator on their current local day. */
export interface CreatorDay {
  userId: string;
  email: string;
  name: string | null;
  timeZone: string;
  day: string;
  hour: number;
  start: Date;
  end: Date;
  deals: DealTerms[];
}

/**
 * Creators in scope right now: the switch on, the address deliverable, the
 * plan lets them post (`postingWallReason`, ADMIN in), and at least one UGC
 * deal that is theirs (not a master, not archived, not the org-root row, not a
 * COMMUNITY deal), has a target, has a live linked account, and existed
 * before their local day began. Two batched reads.
 */
export async function loadCreatorDays(now: Date, userIds?: readonly string[]): Promise<CreatorDay[]> {
  const campaigns = await prisma.campaign.findMany({
    where: {
      ...(userIds ? { userId: { in: [...userIds] } } : {}),
      isMaster: false,
      archivedAt: null,
      dailyVideos: { gt: 0 },
      OR: [{ brandId: null }, { brand: { orgType: { not: COMMUNITY_ORG_TYPE } } }],
      connectedAccounts: { some: { disconnectedAt: null } },
      user: { emailOnDailyTarget: true, emailDeliveryStatus: "ok" },
    },
    select: {
      id: true,
      name: true,
      userId: true,
      brandId: true,
      dailyVideos: true,
      createdAt: true,
      paymentPerVideo: true,
      retainerEnabled: true,
      retainerAmount: true,
    },
  });
  const byUser = new Map<string, DealTerms[]>();
  for (const c of campaigns) {
    if (isOrgRootBrandCampaign(c)) continue;
    byUser.set(c.userId, [
      ...(byUser.get(c.userId) ?? []),
      {
        id: c.id,
        name: c.name,
        dailyVideos: c.dailyVideos,
        createdAt: c.createdAt,
        paymentPerVideo: toNum(c.paymentPerVideo),
        retainerEnabled: c.retainerEnabled,
        retainerAmount: toNumOrNull(c.retainerAmount),
      },
    ]);
  }
  if (byUser.size === 0) return [];

  const users = await prisma.user.findMany({
    where: { id: { in: [...byUser.keys()] } },
    select: {
      ...POSTING_WALL_SELECT,
      id: true,
      email: true,
      name: true,
      timezone: true,
      driveWatchFolders: {
        where: { timezone: { not: null } },
        orderBy: { updatedAt: "desc" },
        take: 1,
        select: { timezone: true },
      },
    },
  });

  const out: CreatorDay[] = [];
  for (const user of users) {
    if (!user.email || postingWallReason(user) !== null) continue;
    const timeZone = resolveTimeZone(user.timezone, user.driveWatchFolders[0]?.timezone);
    const { day, hour } = zonedClock(now, timeZone);
    const { start, end } = zonedDayWindow(day, timeZone);
    // A deal joined today is not owed today (the calendar's isDealActiveOnDay).
    const deals = (byUser.get(user.id) ?? []).filter((d) => d.createdAt < start);
    if (deals.length === 0) continue;
    out.push({ userId: user.id, email: user.email, name: user.name, timeZone, day, hour, start, end, deals });
  }
  return out;
}

/**
 * Each deal's $ per missed video on the creator's day: the earnings
 * calendar's own ladder (lossRateLadder), fed from the same per-video pricing
 * its prior-rates read uses (sumPayByKey), bucketed by the creator's zone.
 * One read for every creator passed.
 */
async function ratesByDeal(creators: readonly CreatorDay[], now: Date): Promise<Map<string, number>> {
  const owner = new Map<string, CreatorDay>();
  for (const c of creators) for (const d of c.deals) owner.set(d.id, c);
  if (owner.size === 0) return new Map();
  const until = new Date(Math.max(...creators.map((c) => c.end.getTime())));
  const [rows, platformAvgPerVideo] = await Promise.all([
    prisma.platformPost.findMany({
      where: {
        ...PAYABLE_WHERE,
        postedAt: { lt: until },
        connectedAccount: { disconnectedAt: null, campaignId: { in: [...owner.keys()] } },
      },
      select: { ...RATE_SELECT, postedAt: true, connectedAccount: { select: { campaignId: true } } },
    }),
    getPlatformAvgPerVideo(now),
  ]);
  type Row = RateRow & { postedAt: Date; connectedAccount: { campaignId: string | null } };
  const sums = sumPayByKey(rows, (row) => {
    const deal = (row as Row).connectedAccount.campaignId;
    const c = deal ? owner.get(deal) : undefined;
    return c ? `${deal}|${zonedClock((row as Row).postedAt, c.timeZone).day}` : null;
  });

  const byDeal = new Map<string, Map<string, PayCell>>();
  const overall = new Map<string, Map<string, PayCell>>(); // creator -> day -> cell
  for (const [key, cell] of sums) {
    const [deal, day] = key.split("|");
    const userId = owner.get(deal)!.userId;
    if (!byDeal.has(deal)) byDeal.set(deal, new Map());
    byDeal.get(deal)!.set(day, cell);
    if (!overall.has(userId)) overall.set(userId, new Map());
    const all = overall.get(userId)!;
    const cur = all.get(day) ?? { sum: 0, n: 0 };
    all.set(day, { sum: cur.sum + cell.sum, n: cur.n + cell.n });
  }

  const out = new Map<string, number>();
  for (const c of creators) {
    const rateFor = lossRateLadder({ byDeal, overall: overall.get(c.userId) ?? new Map(), platformAvgPerVideo });
    for (const d of c.deals) {
      out.set(
        d.id,
        rateFor(
          {
            campaignId: d.id,
            dailyVideos: d.dailyVideos,
            createdAt: d.createdAt.toISOString(),
            archivedAt: null,
            paymentPerVideo: d.paymentPerVideo,
            retainerEnabled: d.retainerEnabled,
            retainerAmount: d.retainerAmount,
          },
          c.day,
        ),
      );
    }
  }
  return out;
}

/**
 * Each creator's deal lines for their day, ONLY for creators with at least
 * one deal still short (nobody else gets a message, so nobody else is priced).
 */
export async function dealLinesFor(
  creators: readonly CreatorDay[],
  now: Date,
): Promise<Map<string, DealLine[]>> {
  const done = await countDoneByDeal(
    creators.flatMap((c) => c.deals.map((d) => ({ id: d.id, start: c.start, end: c.end }))),
  );
  const behind = creators.filter((c) => c.deals.some((d) => (done.get(d.id) ?? 0) < d.dailyVideos));
  const rates = await ratesByDeal(behind, now);
  return new Map(
    behind.map((c) => [
      c.userId,
      c.deals.map((d) => {
        const n = done.get(d.id) ?? 0;
        return { name: d.name, target: d.dailyVideos, done: n, short: Math.max(0, d.dailyVideos - n), rate: rates.get(d.id) ?? 1 };
      }),
    ]),
  );
}

export interface DailyTargetMessage {
  subject: string;
  html: string;
  headers?: Record<string, string>;
  /** Checks only: the Ripple inbox row. The morning plan is email only. */
  inApp?: { title: string; body: string };
}

/** The message for this slot, or null when there is nothing to say. */
export function composeDailyTargetMessage(
  userId: string,
  slot: DailyTargetSlot,
  lines: readonly DealLine[],
  now: Date,
): DailyTargetMessage | null {
  const unsub = dailyTargetUnsubscribe(userId, now.getTime());
  const headers = unsub ? { headers: unsub.headers } : {};
  if (slot === "MORNING") {
    const m = buildDailyTargetMorning(lines, unsub?.url);
    return m && { ...m, ...headers };
  }
  const c = buildDailyTargetCheck(lines, unsub?.url);
  return c && { subject: c.subject, html: c.html, ...headers, inApp: { title: c.title, body: c.body } };
}

/**
 * The outbox's send-time recheck for a `daily-target:*` row: the fresh email
 * (new counts, new link), or why it must not go out.
 */
export async function renderDailyTargetForSend(
  messageKey: string,
  to: string,
  now: Date = new Date(),
): Promise<{ subject: string; html: string; headers?: Record<string, string> } | { skip: "target-met" | "daily-target-ineligible" }> {
  const key = parseDailyTargetKey(messageKey);
  if (!key) return { skip: "daily-target-ineligible" };
  const [creator] = await loadCreatorDays(now, [key.userId]);
  const sameAddress = creator?.email.trim().toLowerCase() === to.trim().toLowerCase();
  if (!creator || creator.day !== key.day || !sameAddress) return { skip: "daily-target-ineligible" };
  const lines = (await dealLinesFor([creator], now)).get(creator.userId) ?? [];
  const message = composeDailyTargetMessage(creator.userId, key.slot, lines, now);
  if (!message) return { skip: "target-met" };
  return { subject: message.subject, html: message.html, headers: message.headers };
}
