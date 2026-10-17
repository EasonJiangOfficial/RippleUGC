/**
 * Readers for __tests__/qa/swello/edge-copy.db.test.ts: what a creator can
 * read about one post, a fixed Eastern wall-clock instant, and a drained
 * credit balance. The simulator and seeds are the shared ones.
 */
import { prisma as db } from "@/lib/prisma";
import { postCreditEntry } from "@/lib/credits/ledger";

/** A raw UTC ISO instant, as `toISOString()` writes it. */
export const ISO_INSTANT = /\d{4}-\d{2}-\d{2}T/;
/** The item's raw-code test: six or more capitals/underscores in a row. */
export const SHOUTED_CODE = /[A-Z_]{6,}/;

const etClock = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));

/** The first instant after `from` whose Eastern wall time is hour:minute. */
export function nextEastern(hour: number, minute: number, from = Date.now()): number {
  const want = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  let t = Math.ceil(from / 60_000) * 60_000;
  for (let i = 0; i < 2 * 24 * 60; i++, t += 60_000) if (etClock(t) === want) return t;
  throw Error(`no ${want} ET in two days`);
}

/** Every sentence the creator can read about this post: its Activity log
 * (PostLog) and its notifications (title and body). */
export async function creatorCopy(uid: string, pid: string): Promise<string[]> {
  const logs = await db.postLog.findMany({ where: { scheduledPostId: pid }, select: { message: true } });
  const told = await db.notification.findMany({ where: { userId: uid, linkUrl: `/posts/${pid}` }, select: { title: true, body: true } });
  return [...logs.map(l => l.message), ...told.flatMap(n => [n.title, n.body ?? ""])];
}

/** Spend the whole balance (an EXPIRY entry), so the next charge is refused. */
export async function drainCredits(uid: string) {
  const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid }, select: { id: true, balanceCredits: true } });
  const balance = account.balanceCredits.toNumber();
  if (balance > 0) await postCreditEntry({ creditAccountId: account.id, type: "EXPIRY", amountCredits: -balance, idempotencyKey: `qa-edge-copy-drain:${uid}:${Date.now()}` });
}
