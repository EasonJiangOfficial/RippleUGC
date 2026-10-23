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
import { MIN_LOSS_RATE_PER_VIDEO, lossRateLadder, type PayCell } from "@/lib/finances/earnings-calendar";
import { POSTING_WALL_SELECT, postingWallReason } from "@/lib/plan/posting-wall";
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
  return slot && Object.hasOwn(SLOT_HOURS, slot) ? { userId, day, slot: slot as DailyTargetSlot } : null;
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
 *
 * The deliverable-address gate covers the bell row too, on purpose (brief R2:
 * one scope, one switch): a bounced address silences both channels until the
 * address is fixed.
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
 * How long a priced deal-day is reused: the whole local day (the key carries
 * the day), so the all-time read below runs about once per creator per day,
 * not on every hourly tick that re-checks their bell row.
 */
const RATE_MEMO_MS = 24 * 60 * 60 * 1000;
const rateMemo = new Map<string, { at: number; rate: number }>();
const memoKey = (dealId: string, day: string) => `${dealId}|${day}`;

/** Test hook. */
export function resetDailyTargetRateMemo(): void {
  rateMemo.clear();
}

/**
 * Each deal's $ per missed video on the creator's day: the earnings
 * calendar's own ladder (lossRateLadder), fed from the same per-video pricing
 * its prior-rates read uses (sumPayByKey), bucketed by the creator's zone.
 *
 * The ladder's levels 2 and 4 are ALL-TIME averages, so the read has no lower
 * date bound (the calendar reads the same history via priorPayByDeal). It is
 * paid once per deal-day, not once per tick or per email: the outbox renders
 * each email again at send time, in this same worker process.
 * ponytail: per-process memo, a day; today's own posts move the 30-day
 * average only slightly and the rate is display only. Size unmeasured on
 * production: pre-aggregate the sums in SQL if this read ever shows up slow.
 */
async function ratesByDeal(creators: readonly CreatorDay[], now: Date): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const owner = new Map<string, CreatorDay>();
  const pricing: CreatorDay[] = [];
  for (const c of creators) {
    // Whole creators only: levels 4-5 average across ALL of a creator's deals.
    const hits = c.deals.map((d) => rateMemo.get(memoKey(d.id, c.day)));
    if (hits.every((h) => h && Math.abs(now.getTime() - h.at) < RATE_MEMO_MS)) {
      c.deals.forEach((d, i) => out.set(d.id, hits[i]!.rate));
    } else {
      pricing.push(c);
      for (const d of c.deals) owner.set(d.id, c);
    }
  }
  if (pricing.length === 0) return out;
  const until = new Date(Math.max(...pricing.map((c) => c.end.getTime())));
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

  for (const c of pricing) {
    const rateFor = lossRateLadder({ byDeal, overall: overall.get(c.userId) ?? new Map(), platformAvgPerVideo });
    for (const d of c.deals) {
      const rate = rateFor(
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
      );
      out.set(d.id, rate);
      rateMemo.set(memoKey(d.id, c.day), { at: now.getTime(), rate });
    }
  }
  if (rateMemo.size > 10_000) {
    for (const [k, v] of rateMemo) if (Math.abs(now.getTime() - v.at) >= RATE_MEMO_MS) rateMemo.delete(k);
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
    now,
  );
  const behind = creators.filter((c) => c.deals.some((d) => (done.get(d.id) ?? 0) < d.dailyVideos));
  const rates = await ratesByDeal(behind, now);
  return new Map(
    behind.map((c) => [
      c.userId,
      c.deals.map((d) => {
        const n = done.get(d.id) ?? 0;
        return { name: d.name, target: d.dailyVideos, done: n, short: Math.max(0, d.dailyVideos - n), rate: rates.get(d.id) ?? MIN_LOSS_RATE_PER_VIDEO };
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

export type DailyTargetSkip = "target-met" | "daily-target-ineligible" | "daily-target-stale";

/**
 * The outbox's send-time recheck for a `daily-target:*` row: the fresh email
 * (new counts, new link), or why it must not go out. A retry that lands past
 * its slot's grace hour is "daily-target-stale": no "still time to post"
 * at 23:30.
 */
export async function renderDailyTargetForSend(
  messageKey: string,
  to: string,
  now: Date = new Date(),
): Promise<{ subject: string; html: string; headers?: Record<string, string> } | { skip: DailyTargetSkip }> {
  const key = parseDailyTargetKey(messageKey);
  if (!key) return { skip: "daily-target-ineligible" };
  const [creator] = await loadCreatorDays(now, [key.userId]);
  const sameAddress = creator?.email.trim().toLowerCase() === to.trim().toLowerCase();
  if (!creator || creator.day !== key.day || !sameAddress) return { skip: "daily-target-ineligible" };
  if (dueSlot(creator.hour) !== key.slot) return { skip: "daily-target-stale" };
  const lines = (await dealLinesFor([creator], now)).get(creator.userId) ?? [];
  const message = composeDailyTargetMessage(creator.userId, key.slot, lines, now);
  if (!message) return { skip: "target-met" };
  return { subject: message.subject, html: message.html, headers: message.headers };
}
