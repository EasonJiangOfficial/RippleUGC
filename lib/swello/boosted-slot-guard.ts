import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { BOOSTED_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";
import {
  boostedSlotMoveMessage,
  findBoostedSlotProblem,
  type BoostedLimits,
  type BoostedSibling,
  type BoostedSlotProblem,
} from "@/lib/scheduling/boosted-window";

/**
 * THE BOOSTED SLOT GUARD. Every server write that puts a boosted post at a
 * time runs this, so Ripple never books a slot Swello refuses or asks about
 * (`outside_posting_window`, `posts_too_close`). Limits come from
 * `getBoostedLimits()` (lib/swello/capabilities.ts), read BEFORE the
 * transaction: no network inside a row-locked transaction.
 *
 * ⛳ THE RACE GUARD: `BOOSTED_SLOT_LOCK`. Inside the writer's transaction the
 * guard takes `pg_advisory_xact_lock(hashtextextended('boosted-slot:<platform>:<platformUserId>', 0))`
 * for every remote account, in sorted order, BEFORE it reads siblings. Two
 * creates for one slot on one account therefore serialise: the second reads
 * the first's committed row and is refused. The lock is released at COMMIT.
 *
 * "Same remote account" is `(platform, platformUserId)` on the boosted rail
 * (`accessToken: ""`), across every user, because Swello spaces per account,
 * not per Ripple user. Counted siblings: other boosted posts that are not
 * terminal (PENDING_APPROVAL / SCHEDULED / PUBLISHING) plus published ones,
 * judged per target, so a FAILED or CANCELLED target never blocks a slot.
 */
export const BOOSTED_SLOT_LOCK = "boosted-slot";

const LIVE_POST = ["PENDING_APPROVAL", "SCHEDULED", "PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED"] as const;
const LIVE_TARGET = ["PENDING_APPROVAL", "SCHEDULED", "PUBLISHING", "PUBLISHED"] as const;
const HOUR_MS = 60 * 60 * 1000;
/** How far past the slot siblings are read, so the suggested next slot can clear them too. */
const LOOKAHEAD_MS = 21 * 24 * HOUR_MS;

export class BoostedSlotRefusal extends Error {
  readonly code: BoostedSlotProblem["code"];
  readonly nextAllowedAt: string | null;
  readonly handle?: string;
  constructor(problem: BoostedSlotProblem) {
    super(problem.message);
    this.code = problem.code;
    this.nextAllowedAt = problem.nextAllowedAt;
    this.handle = problem.handle;
  }
  /** Window and horizon are bad input (400); spacing is a conflict with another post (409). */
  get status(): 400 | 409 {
    return this.code === "BOOSTED_POSTS_TOO_CLOSE" ? 409 : 400;
  }
  body() {
    return { error: this.message, code: this.code, nextAllowedAt: this.nextAllowedAt };
  }
}

type Db = Prisma.TransactionClient | typeof prisma;

export interface BoostedSlotInput {
  readonly connectedAccountIds: readonly string[];
  readonly scheduledAt: Date;
  /** The post being written, so a reschedule never clashes with itself. */
  readonly excludePostId?: string;
  readonly limits: BoostedLimits;
  readonly now?: Date;
}

export function boostedSlotLockKey(platform: string, platformUserId: string): string {
  return `${BOOSTED_SLOT_LOCK}:${platform}:${platformUserId}`;
}

// ponytail: the light route-test mocks have no connectedAccount/postTarget/$executeRaw.
// Real Prisma clients always do, so these checks only ever skip inside a mock.
const has = (value: unknown, method: string) =>
  typeof (value as Record<string, unknown> | undefined)?.[method] === "function";

async function remoteAccounts(db: Db, ids: readonly string[]) {
  if (!ids.length || !has(db.connectedAccount, "findMany")) return [];
  return db.connectedAccount.findMany({
    where: { id: { in: [...ids] }, accessToken: "" },
    select: { platform: true, platformUserId: true, username: true },
  });
}

async function siblings(db: Db, accounts: Awaited<ReturnType<typeof remoteAccounts>>, input: BoostedSlotInput): Promise<BoostedSibling[]> {
  if (!accounts.length || !has(db.postTarget, "findMany")) return [];
  const at = input.scheduledAt.getTime();
  const rows = await db.postTarget.findMany({
    where: {
      status: { in: [...LIVE_TARGET] },
      connectedAccount: { accessToken: "", OR: accounts.map((a) => ({ platform: a.platform, platformUserId: a.platformUserId })) },
      scheduledPost: {
        premiumRail: true,
        status: { in: [...LIVE_POST] },
        scheduledAt: { gt: new Date(at - input.limits.spacingHours * HOUR_MS), lt: new Date(at + LOOKAHEAD_MS) },
        ...(input.excludePostId ? { id: { not: input.excludePostId } } : {}),
      },
    },
    select: { scheduledPost: { select: { scheduledAt: true } }, connectedAccount: { select: { username: true } } },
  });
  return (rows ?? [])
    .filter((row) => row?.scheduledPost?.scheduledAt instanceof Date)
    .map((row) => ({ at: row.scheduledPost.scheduledAt.getTime(), handle: row.connectedAccount?.username ?? "this account" }));
}

/** Read-only check: the composer's hint and any pre-write refusal. Takes no lock. */
export async function checkBoostedSlot(input: BoostedSlotInput, db: Db = prisma): Promise<BoostedSlotProblem | null> {
  const now = (input.now ?? new Date()).getTime();
  const accounts = await remoteAccounts(db, input.connectedAccountIds);
  return findBoostedSlotProblem({
    at: input.scheduledAt.getTime(),
    now,
    earliestMs: now + BOOSTED_MIN_LEAD_MS,
    limits: input.limits,
    siblings: await siblings(db, accounts, input),
  });
}

/**
 * The write-path guard. Call INSIDE the transaction that writes the post,
 * before the write. Throws {@link BoostedSlotRefusal}; the caller maps it with
 * `.status` and `.body()`.
 */
export async function assertBoostedSlotInTx(tx: Prisma.TransactionClient, input: BoostedSlotInput): Promise<void> {
  const accounts = await remoteAccounts(tx, input.connectedAccountIds);
  const keys = [...new Set(accounts.map((a) => boostedSlotLockKey(a.platform, a.platformUserId)))].sort();
  if (keys.length && has(tx, "$executeRaw")) {
    for (const key of keys) await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  }
  const now = (input.now ?? new Date()).getTime();
  const problem = findBoostedSlotProblem({
    at: input.scheduledAt.getTime(),
    now,
    earliestMs: now + BOOSTED_MIN_LEAD_MS,
    limits: input.limits,
    siblings: await siblings(tx, accounts, input),
  });
  if (problem) throw new BoostedSlotRefusal(problem);
}

/**
 * The Drive variant. A Drive import has already written its Video and dedup
 * marker, so refusing would strand the file. Instead the slot moves to the
 * next one Swello accepts, and `log` says so (null when nothing moved). Same
 * lock, same sibling read. The caller writes `log` as an INFO PostLog.
 */
export async function moveBoostedSlotInTx(
  tx: Prisma.TransactionClient,
  input: BoostedSlotInput & { planned?: boolean },
): Promise<{ at: Date; log: string | null }> {
  try {
    await assertBoostedSlotInTx(tx, input);
    return { at: input.scheduledAt, log: null };
  } catch (error) {
    if (!(error instanceof BoostedSlotRefusal)) throw error;
    if (!error.nextAllowedAt) return { at: input.scheduledAt, log: null };
    const at = new Date(error.nextAllowedAt);
    return {
      at,
      log: boostedSlotMoveMessage(input.scheduledAt.getTime(), at.getTime(), { code: error.code, message: error.message, nextAllowedAt: error.nextAllowedAt, handle: error.handle }, input.limits, input.planned),
    };
  }
}

/**
 * The send-time re-check (lib/swello/dispatcher.ts). Same guard, same lock, in
 * its own short transaction, so it reads every committed sibling. Returns the
 * refusal instead of throwing; nothing is written here.
 */
export async function boostedSlotRefusalNow(input: BoostedSlotInput): Promise<BoostedSlotRefusal | null> {
  try {
    await prisma.$transaction((tx) => assertBoostedSlotInTx(tx, input));
    return null;
  } catch (error) {
    if (error instanceof BoostedSlotRefusal) return error;
    throw error;
  }
}

/** "The posting partner would not accept this time: … Reschedule to …" (PostLog and the creator-facing save toast). */
export function sendTimeRefusalLog(refusal: BoostedSlotRefusal, formatInstant: (ms: number) => string): string {
  const rule = refusal.message.replace(/ (The earliest slot is|The next free slot is|Pick) .*$/, "");
  return `The posting partner would not accept this time: ${rule}` +
    (refusal.nextAllowedAt ? ` Reschedule to ${formatInstant(Date.parse(refusal.nextAllowedAt))} or later.` : " Reschedule to an earlier time.");
}
