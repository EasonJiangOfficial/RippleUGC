/**
 * splitMixedBucketGroups — keep every auto UnifiedVideo on at most ONE deal
 * after an account's deal changes. A no-deal member never makes a group
 * "mixed" (lib/matching/deal-rule.ts); only two different deals do.
 *
 * An in-memory Prisma double: the three raw SQL statements are answered from
 * the store, and FOR UPDATE is a real per-row FIFO mutex held until the
 * transaction callback settles, so Promise.all passes genuinely contend.
 * The real-Postgres twin is integration/unified-video-buckets.integration.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Post {
  account: string;
  manualEarningsOverride?: number | null;
  overrideSource?: string | null;
}
interface Link {
  id: string;
  groupId: string;
  postId: string;
  manualOverride: boolean;
}

const store = vi.hoisted(() => ({
  groups: [] as { id: string; userId: string }[],
  links: [] as Link[],
  posts: {} as Record<string, Post>,
  /** account id → campaignId (null = no deal). */
  accounts: {} as Record<string, string | null>,
  /** Fires once the row lock is held — simulates a writer that committed
   * while this transaction waited on the lock. */
  onLock: null as ((groupId: string) => void) | null,
  /** Make the members re-read of this group throw. */
  failGroup: null as string | null,
  locks: new Map<string, Promise<void>>(),
  lockOrder: [] as string[],
  writes: 0,
}));

vi.mock("@/lib/prisma", () => {
  const sql = (strings: TemplateStringsArray) => strings.join("?");
  // COUNT(DISTINCT campaignId) ignores NULL, exactly like the SQL.
  const dealsOf = (groupId: string) =>
    new Set(
      store.links
        .filter((l) => l.groupId === groupId)
        .map((l) => store.accounts[store.posts[l.postId].account])
        .filter((d) => d !== null),
    );

  function makeClient(held: (() => void)[] | null): any {
    return {
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = sql(strings);
        if (text.includes("GROUP BY")) {
          const userId = values[0] as string;
          return store.groups
            .filter((g) => g.userId === userId && dealsOf(g.id).size > 1)
            .map((g) => ({ id: g.id }))
            .sort((a, b) => a.id.localeCompare(b.id));
        }
        if (text.includes("FOR UPDATE")) {
          if (!held) throw new Error("FOR UPDATE outside a transaction");
          const id = values[0] as string;
          const prev = store.locks.get(id) ?? Promise.resolve();
          let release!: () => void;
          const mine = new Promise<void>((r) => (release = r));
          store.locks.set(id, prev.then(() => mine));
          await prev;
          held.push(release);
          store.lockOrder.push(id);
          store.onLock?.(id);
          return store.groups
            .filter((g) => g.id === id)
            .map((g) => ({ userId: g.userId }));
        }
        // Members re-read under the lock.
        const id = values[0] as string;
        if (store.failGroup === id) throw new Error("boom");
        return store.links
          .filter((l) => l.groupId === id)
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((l) => ({
            id: l.id,
            manualOverride: l.manualOverride,
            manualEarningsOverride:
              store.posts[l.postId].manualEarningsOverride ?? null,
            overrideSource: store.posts[l.postId].overrideSource ?? null,
            campaignId: store.accounts[store.posts[l.postId].account],
          }));
      },
      unifiedVideo: {
        // The split path deletes a group whose kept bucket is < 2 (cascade).
        delete: async ({ where }: any) => {
          store.writes++;
          if (!store.groups.some((g) => g.id === where.id)) {
            throw Object.assign(new Error("not found"), { code: "P2025" });
          }
          store.groups = store.groups.filter((g) => g.id !== where.id);
          store.links = store.links.filter((l) => l.groupId !== where.id);
          return { id: where.id };
        },
      },
      unifiedVideoLink: {
        deleteMany: async ({ where }: any) => {
          store.writes++;
          const before = store.links.length;
          store.links = store.links.filter(
            (l) =>
              !(where.id.in.includes(l.id) && l.groupId === where.unifiedVideoId),
          );
          return { count: before - store.links.length };
        },
      },
      // NOTE: no matchExclusion here on purpose. The repair must never write
      // one — a split is not a user's unmatch — so any call throws.
    };
  }

  const prisma = makeClient(null);
  prisma.$transaction = async (fn: (tx: any) => Promise<unknown>) => {
    const held: (() => void)[] = [];
    try {
      return await fn(makeClient(held));
    } finally {
      for (const release of held) release();
    }
  };
  return { prisma };
});

import { splitMixedBucketGroups } from "@/lib/matching/split-mixed-groups";

const U = "user-1";
// Accounts: one per platform per bucket.
const ACCOUNTS: Record<string, string | null> = {
  "ig-d": "deal-d",
  "tt-d": "deal-d",
  "yt-d": "deal-d",
  "fb-d": "deal-d",
  "ig-e": "deal-e",
  "tt-e": "deal-e",
  "yt-e": "deal-e",
  "fb-e": "deal-e",
  "ig-n": null,
  "tt-n": null,
  "yt-n": null,
  "fb-n": null,
};

let linkSeq = 0;
/** Seed one group of posts; each post id doubles as its account id prefix. */
function group(
  id: string,
  members: { post: string; account: string; manual?: boolean; post_?: Partial<Post> }[],
  userId = U,
) {
  store.groups.push({ id, userId });
  for (const m of members) {
    store.posts[m.post] = { account: m.account, ...m.post_ };
    store.links.push({
      id: `l-${String(++linkSeq).padStart(3, "0")}`,
      groupId: id,
      postId: m.post,
      manualOverride: m.manual ?? false,
    });
  }
}
const membersOf = (groupId: string) =>
  store.links
    .filter((l) => l.groupId === groupId)
    .map((l) => l.postId)
    .sort();
const linked = (postId: string) => store.links.some((l) => l.postId === postId);

beforeEach(() => {
  store.groups = [];
  store.links = [];
  store.posts = {};
  store.accounts = { ...ACCOUNTS };
  store.onLock = null;
  store.failGroup = null;
  store.locks = new Map();
  store.lockOrder = [];
  store.writes = 0;
  linkSeq = 0;
});

describe("splitMixedBucketGroups — what it leaves alone", () => {
  it("a deal + no-deal group is LEFT UNTOUCHED (no deal fits any deal)", async () => {
    group("g1", [
      { post: "ig", account: "ig-d" },
      { post: "tt", account: "tt-d" },
      { post: "yt", account: "yt-n" },
    ]);
    group("g2", [
      { post: "ig2", account: "ig-d" },
      { post: "tt2", account: "tt-n" },
    ]);
    const r = await splitMixedBucketGroups(U);
    expect(r).toEqual({ groupsSplit: 0, groupsDissolved: 0, linksRemoved: 0, groupsSkipped: 0 });
    expect(store.writes).toBe(0);
    expect(store.lockOrder).toEqual([]); // never even locked
    expect(membersOf("g1")).toEqual(["ig", "tt", "yt"]);
    expect(membersOf("g2")).toEqual(["ig2", "tt2"]);
  });

  it("leaves one-deal and all-no-deal groups alone", async () => {
    group("g-deal", [
      { post: "ig", account: "ig-d" },
      { post: "tt", account: "tt-d" },
    ]);
    group("g-null", [
      { post: "ig2", account: "ig-n" },
      { post: "tt2", account: "tt-n" },
    ]);
    const r = await splitMixedBucketGroups(U);
    expect(r.groupsSplit + r.groupsDissolved + r.groupsSkipped).toBe(0);
    expect(store.writes).toBe(0);
  });

  it("only touches the given user's groups", async () => {
    group("g-other", [
      { post: "ig", account: "ig-d" },
      { post: "tt", account: "tt-e" },
    ], "user-2");
    await splitMixedBucketGroups(U);
    expect(membersOf("g-other")).toEqual(["ig", "tt"]);
  });
});

describe("splitMixedBucketGroups — splits two deals", () => {
  it("deal A + deal B: unlinks the minority deal's post", async () => {
    group("g1", [
      { post: "ig", account: "ig-d" },
      { post: "tt", account: "tt-d" },
      { post: "yt", account: "yt-e" },
    ]);
    const r = await splitMixedBucketGroups(U);
    expect(r).toEqual({ groupsSplit: 1, groupsDissolved: 0, linksRemoved: 1, groupsSkipped: 0 });
    expect(membersOf("g1")).toEqual(["ig", "tt"]);
    expect(linked("yt")).toBe(false);
  });

  it("A + B + no deal: the no-deal member STAYS with the keeper", async () => {
    group("g1", [
      { post: "ig", account: "ig-d" },
      { post: "tt", account: "tt-d" },
      { post: "yt", account: "yt-e" },
      { post: "fb", account: "fb-n" },
    ]);
    await splitMixedBucketGroups(U);
    expect(membersOf("g1")).toEqual(["fb", "ig", "tt"]);
    expect(linked("yt")).toBe(false);
  });

  it("1 + 1 + no deal: the smaller deal id keeps the no-deal member, the group survives", async () => {
    group("g1", [
      { post: "ig", account: "ig-e" },
      { post: "tt", account: "tt-d" },
      { post: "yt", account: "yt-n" },
    ]);
    const r = await splitMixedBucketGroups(U);
    expect(r.groupsSplit).toBe(1);
    expect(membersOf("g1")).toEqual(["tt", "yt"]);
  });

  it("a 1 + 1 two-deal group is DISSOLVED (no 1-link group is left behind)", async () => {
    group("g1", [
      { post: "ig", account: "ig-d" },
      { post: "tt", account: "tt-e" },
    ]);
    const r = await splitMixedBucketGroups(U);
    expect(r).toEqual({ groupsSplit: 0, groupsDissolved: 1, linksRemoved: 2, groupsSkipped: 0 });
    expect(store.groups).toHaveLength(0);
    expect(store.links).toHaveLength(0);
  });

  it("a 2 + 2 deal tie keeps the smaller campaignId's pair", async () => {
    group("g1", [
      { post: "ig", account: "ig-e" },
      { post: "tt", account: "tt-e" },
      { post: "yt", account: "yt-d" },
      { post: "fb", account: "fb-d" },
    ]);
    await splitMixedBucketGroups(U);
    expect(membersOf("g1")).toEqual(["fb", "yt"]);
  });
});

describe("splitMixedBucketGroups — vetoes (never touched, logged)", () => {
  it("never touches a two-deal group with a manualOverride link", async () => {
    group("g1", [
      { post: "ig", account: "ig-d", manual: true },
      { post: "tt", account: "tt-d" },
      { post: "yt", account: "yt-e" },
    ]);
    const r = await splitMixedBucketGroups(U);
    expect(r.groupsSkipped).toBe(1);
    expect(store.writes).toBe(0);
    expect(membersOf("g1")).toEqual(["ig", "tt", "yt"]);
  });

  it("never splits a two-deal group carrying a BRAND-locked earnings override", async () => {
    const brand = { manualEarningsOverride: 40, overrideSource: "BRAND" };
    group("g1", [
      { post: "ig", account: "ig-d", post_: brand },
      { post: "tt", account: "tt-d", post_: brand },
      { post: "yt", account: "yt-e", post_: brand },
    ]);
    const r = await splitMixedBucketGroups(U);
    expect(r.groupsSkipped).toBe(1);
    expect(store.writes).toBe(0);
    expect(membersOf("g1")).toEqual(["ig", "tt", "yt"]);
  });

  it("never splits a two-deal group carrying a SELF earnings override either", async () => {
    group("g1", [
      { post: "ig", account: "ig-d", post_: { manualEarningsOverride: 5, overrideSource: "SELF" } },
      { post: "tt", account: "tt-e" },
    ]);
    const r = await splitMixedBucketGroups(U);
    expect(r.groupsSkipped).toBe(1);
    expect(store.groups).toHaveLength(1);
  });
});

describe("splitMixedBucketGroups — races", () => {
  it("is idempotent: a second run is a no-op", async () => {
    group("g1", [
      { post: "ig", account: "ig-d" },
      { post: "tt", account: "tt-d" },
      { post: "yt", account: "yt-e" },
    ]);
    await splitMixedBucketGroups(U);
    const writes = store.writes;
    const again = await splitMixedBucketGroups(U);
    expect(again).toEqual({ groupsSplit: 0, groupsDissolved: 0, linksRemoved: 0, groupsSkipped: 0 });
    expect(store.writes).toBe(writes);
  });

  it("two concurrent passes (Promise.all) split each group exactly once", async () => {
    group("g1", [
      { post: "ig", account: "ig-d" },
      { post: "tt", account: "tt-d" },
      { post: "yt", account: "yt-e" },
    ]);
    group("g2", [
      { post: "ig2", account: "ig-d" },
      { post: "tt2", account: "tt-e" },
    ]);
    const [a, b] = await Promise.all([
      splitMixedBucketGroups(U),
      splitMixedBucketGroups(U),
    ]);
    // Both passes saw both groups in the unlocked scan...
    expect(store.lockOrder.sort()).toEqual(["g1", "g1", "g2", "g2"]);
    // ...but the loser re-read under the lock and found nothing to do.
    expect(a.groupsSplit + b.groupsSplit).toBe(1);
    expect(a.groupsDissolved + b.groupsDissolved).toBe(1);
    expect(a.linksRemoved + b.linksRemoved).toBe(3);
    expect(store.writes).toBe(2);
    expect(membersOf("g1")).toEqual(["ig", "tt"]);
    expect(store.groups.map((g) => g.id)).toEqual(["g1"]);
  });

  it("decides from the re-read UNDER the lock: a rebind that fixed the group wins", async () => {
    group("g1", [
      { post: "ig", account: "ig-d" },
      { post: "tt", account: "tt-e" },
    ]);
    // The coach moves the TikTok account off deal-e while we wait on the lock.
    store.onLock = () => {
      store.accounts["tt-e"] = null;
    };
    const r = await splitMixedBucketGroups(U);
    expect(r.groupsDissolved + r.groupsSplit).toBe(0);
    expect(membersOf("g1")).toEqual(["ig", "tt"]);
  });

  it("decides from the re-read UNDER the lock: a brand override that landed meanwhile vetoes", async () => {
    group("g1", [
      { post: "ig", account: "ig-d" },
      { post: "tt", account: "tt-d" },
      { post: "yt", account: "yt-e" },
    ]);
    store.onLock = () => {
      for (const id of ["ig", "tt", "yt"]) {
        store.posts[id].manualEarningsOverride = 25;
        store.posts[id].overrideSource = "BRAND";
      }
    };
    const r = await splitMixedBucketGroups(U);
    expect(r.groupsSkipped).toBe(1);
    expect(membersOf("g1")).toEqual(["ig", "tt", "yt"]);
  });

  it("a group dissolved by someone else while we waited is skipped cleanly", async () => {
    group("g1", [
      { post: "ig", account: "ig-d" },
      { post: "tt", account: "tt-e" },
    ]);
    store.onLock = (id) => {
      store.groups = store.groups.filter((g) => g.id !== id);
      store.links = store.links.filter((l) => l.groupId !== id);
    };
    const r = await splitMixedBucketGroups(U);
    expect(r).toEqual({ groupsSplit: 0, groupsDissolved: 0, linksRemoved: 0, groupsSkipped: 0 });
    expect(store.writes).toBe(0);
  });

  it("one failing group never blocks the rest; the next run retries it", async () => {
    group("g1", [
      { post: "ig", account: "ig-d" },
      { post: "tt", account: "tt-e" },
    ]);
    group("g2", [
      { post: "ig2", account: "ig-d" },
      { post: "tt2", account: "tt-e" },
    ]);
    store.failGroup = "g1";
    const first = await splitMixedBucketGroups(U);
    expect(first.groupsDissolved).toBe(1);
    expect(store.groups.map((g) => g.id)).toEqual(["g1"]);

    store.failGroup = null;
    const retry = await splitMixedBucketGroups(U);
    expect(retry.groupsDissolved).toBe(1);
    expect(store.groups).toHaveLength(0);
  });
});
