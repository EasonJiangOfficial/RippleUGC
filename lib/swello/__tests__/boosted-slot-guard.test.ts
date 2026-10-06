import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import type { Prisma } from "@prisma/client";
import { LAST_KNOWN_BOOSTED_LIMITS as limits } from "@/lib/scheduling/boosted-window";
import {
  assertBoostedSlotInTx,
  BoostedSlotRefusal,
  boostedSlotLockKey,
  checkBoostedSlot,
  moveBoostedSlotInTx,
} from "../boosted-slot-guard";

/**
 * An in-memory stand-in for the three tables the guard reads, plus Postgres
 * advisory-lock semantics: `pg_advisory_xact_lock(key)` waits until no other
 * open transaction holds `key`, and every lock is released when the
 * transaction ends. This proves the guard's ORDER (lock, then read, then the
 * caller writes) closes the race; the real lock is exercised only on Postgres.
 */
type Account = { id: string; platform: string; platformUserId: string; username: string; accessToken: string };
type Post = { id: string; premiumRail: boolean; status: string; scheduledAt: Date; targets: { connectedAccountId: string; status: string }[] };

function world(accounts: Account[], posts: Post[] = [], { locks = true } = {}) {
  const held = new Map<string, Promise<void>>();
  const db = (txLocks: Array<() => void>) => ({
    connectedAccount: {
      findMany: async ({ where }: { where: { id: { in: string[] }; accessToken: string } }) =>
        accounts.filter((a) => where.id.in.includes(a.id) && a.accessToken === where.accessToken),
    },
    postTarget: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findMany: async ({ where }: { where: any }) => {
        const out: unknown[] = [];
        for (const post of posts) {
          const sp = where.scheduledPost;
          if (post.premiumRail !== sp.premiumRail || !sp.status.in.includes(post.status)) continue;
          if (!(post.scheduledAt > sp.scheduledAt.gt && post.scheduledAt < sp.scheduledAt.lt)) continue;
          if (sp.id && post.id === sp.id.not) continue;
          for (const target of post.targets) {
            const account = accounts.find((a) => a.id === target.connectedAccountId)!;
            if (!where.status.in.includes(target.status) || account.accessToken !== where.connectedAccount.accessToken) continue;
            if (!where.connectedAccount.OR.some((k: { platform: string; platformUserId: string }) => k.platform === account.platform && k.platformUserId === account.platformUserId)) continue;
            out.push({ scheduledPost: { scheduledAt: post.scheduledAt }, connectedAccount: { username: account.username } });
          }
        }
        return out;
      },
    },
    $executeRaw: async (sql: { values: unknown[] }) => {
      if (!locks) return 0;
      const key = String(sql.values[0]);
      while (held.has(key)) await held.get(key);
      let release!: () => void;
      held.set(key, new Promise<void>((r) => { release = () => { held.delete(key); r(); }; }));
      txLocks.push(release);
      return 1;
    },
  });
  async function transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const txLocks: Array<() => void> = [];
    try {
      return await fn(db(txLocks) as unknown as Prisma.TransactionClient);
    } finally {
      txLocks.forEach((release) => release());
    }
  }
  return { posts, transaction, read: db([]) as unknown as Prisma.TransactionClient };
}

const partner = (id: string, remote: string, username = id): Account => ({ id, platform: "INSTAGRAM", platformUserId: `partner:swello:${remote}`, username, accessToken: "" });
const now = new Date("2026-10-03T12:00:00Z");
const slot = new Date("2026-10-04T16:16:00Z"); // 12:16 ET
const H = 60 * 60 * 1000;
const post = (id: string, at: Date, accountId: string, status = "SCHEDULED", targetStatus = status): Post =>
  ({ id, premiumRail: true, status, scheduledAt: at, targets: [{ connectedAccountId: accountId, status: targetStatus }] });

describe("spacing across remote accounts", () => {
  it("refuses 2 h from a boosted post on the same remote account, even under another Ripple user", async () => {
    const w = world([partner("mine", "77", "creator"), partner("theirs", "77", "creator")], [post("sibling", slot, "theirs")]);
    const problem = await checkBoostedSlot({ connectedAccountIds: ["mine"], scheduledAt: new Date(slot.getTime() - 2 * H), limits, now }, w.read);
    expect(problem?.code).toBe("BOOSTED_POSTS_TOO_CLOSE");
    expect(problem?.message).toContain("@creator need 6 hours");
  });

  it("ignores boosted posts on unrelated accounts", async () => {
    const w = world([partner("a", "1"), partner("b", "2")], [post("other", slot, "b")]);
    expect(await checkBoostedSlot({ connectedAccountIds: ["a"], scheduledAt: slot, limits, now }, w.read)).toBeNull();
  });

  it("ignores API-rail accounts and non-boosted posts", async () => {
    const api = { ...partner("api", "1"), accessToken: "encrypted" };
    const normal = { ...post("normal", slot, "a"), premiumRail: false };
    const w = world([partner("a", "1"), api], [normal]);
    expect(await checkBoostedSlot({ connectedAccountIds: ["a", "api"], scheduledAt: slot, limits, now }, w.read)).toBeNull();
  });

  it.each([
    ["FAILED post", "FAILED", "FAILED"],
    ["CANCELLED post", "CANCELLED", "CANCELLED"],
    ["REJECTED post", "REJECTED", "REJECTED"],
    ["FAILED target on a partly published post", "PARTIALLY_PUBLISHED", "FAILED"],
  ])("a %s does not block the slot", async (_label, status, targetStatus) => {
    const w = world([partner("a", "1")], [post("dead", slot, "a", status, targetStatus)]);
    expect(await checkBoostedSlot({ connectedAccountIds: ["a"], scheduledAt: new Date(slot.getTime() + H), limits, now }, w.read)).toBeNull();
  });

  it.each(["PUBLISHED", "PENDING_APPROVAL", "PUBLISHING"])("a %s post within 6 h does block", async (status) => {
    const w = world([partner("a", "1")], [post("live", slot, "a", status)]);
    expect((await checkBoostedSlot({ connectedAccountIds: ["a"], scheduledAt: new Date(slot.getTime() + H), limits, now }, w.read))?.code).toBe("BOOSTED_POSTS_TOO_CLOSE");
  });
});

describe("the reschedule path", () => {
  it("a post never clashes with itself when moved by an hour", async () => {
    const w = world([partner("a", "1")], [post("self", slot, "a")]);
    await expect(w.transaction((tx) => assertBoostedSlotInTx(tx, { connectedAccountIds: ["a"], scheduledAt: new Date(slot.getTime() + H), excludePostId: "self", limits, now }))).resolves.toBeUndefined();
  });

  it("moving next to a sibling is refused with the next free slot", async () => {
    const w = world([partner("a", "1", "handle")], [post("self", new Date(slot.getTime() + 24 * H), "a"), post("sibling", slot, "a")]);
    const error = await w.transaction((tx) => assertBoostedSlotInTx(tx, { connectedAccountIds: ["a"], scheduledAt: new Date(slot.getTime() + 3 * H), excludePostId: "self", limits, now })).catch((e) => e);
    expect(error).toBeInstanceOf(BoostedSlotRefusal);
    expect(error.status).toBe(409);
    expect(error.body()).toEqual({
      error: "Boosted posts on @handle need 6 hours between them. The next free slot is Sun, Oct 4, 6:16 PM ET.",
      code: "BOOSTED_POSTS_TOO_CLOSE",
      nextAllowedAt: "2026-10-04T22:16:00.000Z",
    });
  });

  it("moving outside the window is a 400 with the earliest slot", async () => {
    const w = world([partner("a", "1")]);
    const error = await w.transaction((tx) => assertBoostedSlotInTx(tx, { connectedAccountIds: ["a"], scheduledAt: new Date("2026-10-04T10:16:00Z"), limits, now })).catch((e) => e);
    expect(error.status).toBe(400);
    expect(error.code).toBe("BOOSTED_OUTSIDE_POSTING_WINDOW");
    expect(error.nextAllowedAt).toBe("2026-10-04T12:00:00.000Z");
  });
});

describe("BOOSTED_SLOT_LOCK", () => {
  it("is keyed on the remote account", () => {
    expect(boostedSlotLockKey("INSTAGRAM", "partner:swello:77")).toBe("boosted-slot:INSTAGRAM:partner:swello:77");
  });

  async function race(locks: boolean) {
    const w = world([partner("a", "77"), partner("b", "77")], [], { locks });
    const create = (id: string, account: string) => w.transaction(async (tx) => {
      await assertBoostedSlotInTx(tx, { connectedAccountIds: [account], scheduledAt: slot, limits, now });
      await new Promise((r) => setTimeout(r, 5)); // the insert takes time
      w.posts.push(post(id, slot, account));
      return id;
    });
    return Promise.allSettled([create("first", "a"), create("second", "b")]);
  }

  it("two creates for the same slot on one remote account: exactly one is accepted", async () => {
    const results = await race(true);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(BoostedSlotRefusal);
  });

  it("control: without the lock both would be accepted, so the test can fail", async () => {
    const results = await race(false);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
  });
});

describe("the Drive variant moves instead of refusing", () => {
  it("returns the next accepted slot", async () => {
    const w = world([partner("a", "1")], [post("sibling", slot, "a")]);
    const moved = await w.transaction((tx) => moveBoostedSlotInTx(tx, { connectedAccountIds: ["a"], scheduledAt: new Date("2026-10-04T10:16:00Z"), limits, now }));
    expect(moved.at.toISOString()).toBe("2026-10-04T22:16:00.000Z");
    expect(moved.log).toBe("Moved from Sun, Oct 4, 6:16 AM ET to Sun, Oct 4, 6:16 PM ET: boosted posting runs 8 AM to 2 AM Eastern.");
  });

  it("a spacing move names the handle; a creator-set planned time says so", async () => {
    const w = world([partner("a", "1", "deskdaily")], [post("sibling", slot, "a")]);
    const moved = await w.transaction((tx) => moveBoostedSlotInTx(tx, { connectedAccountIds: ["a"], scheduledAt: new Date(slot.getTime() + 2 * H), limits, now, planned: true }));
    expect(moved.log).toBe("Your planned time was moved from Sun, Oct 4, 2:16 PM ET to Sun, Oct 4, 6:16 PM ET: boosted posting needs 6 hours between posts on @deskdaily.");
  });

  it("a clear slot does not move and writes nothing", async () => {
    const w = world([partner("a", "1")]);
    expect(await w.transaction((tx) => moveBoostedSlotInTx(tx, { connectedAccountIds: ["a"], scheduledAt: slot, limits, now }))).toEqual({ at: slot, log: null });
  });
});
