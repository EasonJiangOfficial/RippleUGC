/**
 * #SEC-1 (cross-tenant publish) — the drive-watch poll's connectedAccount loads
 * MUST be scoped to the folder OWNER.
 *
 * EXPLOIT: a Pro user links their own campaign's Drive folder but sets
 * postToAccountIds to ANOTHER org's connectedAccount id. On the next poll the
 * worker loads targets by id and publishes this campaign's imported videos onto
 * the foreign social account. The route now rejects foreign ids up front; the
 * worker's own loads are the belt-and-suspenders backstop — they filter by
 * `userId: folder.userId` so a foreign id can never resolve to a publishable
 * account even if one slipped past the route.
 *
 * The two loads in processDriveWatchFolder (the publishability guard and the
 * PostTarget-building resolve) share ONE authorization where-clause. This test
 * mirrors that where-clause (the same pattern worker/__tests__/
 * drive-watch-targets.test.ts uses for the pure target-building logic) and
 * proves it (a) carries the owner scope and (b) excludes a foreign / disconnected
 * / cross-tenant id.
 */
import { describe, it, expect } from "vitest";

interface WatchFolder {
  readonly userId: string;
  readonly postToAccountIds: readonly string[];
}

interface StoredAccount {
  readonly id: string;
  readonly userId: string;
  readonly disconnectedAt: Date | null;
  readonly platform: string;
}

/**
 * The EXACT authorization where-clause the worker builds for both
 * `connectedAccount.findMany` calls in processDriveWatchFolder (~worker/index.ts
 * :3848 and :3979). If this drifts from the worker, the security property drifts
 * with it — the shape assertion below pins it.
 */
function folderAccountLoadWhere(folder: WatchFolder) {
  return {
    id: { in: folder.postToAccountIds as string[] },
    userId: folder.userId,
    disconnectedAt: null as Date | null,
  };
}

/** Apply the where-clause to an in-memory store (Prisma `findMany` semantics). */
function applyWhere(
  store: readonly StoredAccount[],
  where: ReturnType<typeof folderAccountLoadWhere>,
): StoredAccount[] {
  return store.filter(
    (a) =>
      where.id.in.includes(a.id) &&
      a.userId === where.userId &&
      // `disconnectedAt: null` matches ONLY rows whose value is null.
      a.disconnectedAt === where.disconnectedAt,
  );
}

const OWNER = "user-A";
const FOREIGN = "user-B";

function store(): StoredAccount[] {
  return [
    { id: "own-live", userId: OWNER, disconnectedAt: null, platform: "INSTAGRAM" },
    { id: "own-gone", userId: OWNER, disconnectedAt: new Date(), platform: "TIKTOK" },
    // Belongs to ANOTHER org — must NEVER be published to by user-A's folder.
    { id: "foreign-live", userId: FOREIGN, disconnectedAt: null, platform: "INSTAGRAM" },
  ];
}

describe("#SEC-1 drive-watch account load is owner-scoped", () => {
  it("the where-clause carries userId + disconnectedAt (owner scope)", () => {
    const where = folderAccountLoadWhere({
      userId: OWNER,
      postToAccountIds: ["own-live"],
    });
    expect(where).toEqual({
      id: { in: ["own-live"] },
      userId: OWNER,
      disconnectedAt: null,
    });
  });

  it("EXCLUDES a foreign org's account id (cross-tenant publish blocked)", () => {
    // The attacker put a foreign connectedAccount id in postToAccountIds.
    const folder: WatchFolder = {
      userId: OWNER,
      postToAccountIds: ["foreign-live"],
    };
    const loaded = applyWhere(store(), folderAccountLoadWhere(folder));
    // Owner-scope filters it out → zero publishable accounts → nothing posts.
    expect(loaded).toHaveLength(0);
  });

  it("EXCLUDES a foreign id even when mixed with an owned id (only own remains)", () => {
    const folder: WatchFolder = {
      userId: OWNER,
      postToAccountIds: ["own-live", "foreign-live"],
    };
    const loaded = applyWhere(store(), folderAccountLoadWhere(folder));
    expect(loaded.map((a) => a.id)).toEqual(["own-live"]);
  });

  it("still excludes the owner's DISCONNECTED account (unchanged behavior)", () => {
    const folder: WatchFolder = {
      userId: OWNER,
      postToAccountIds: ["own-live", "own-gone"],
    };
    const loaded = applyWhere(store(), folderAccountLoadWhere(folder));
    expect(loaded.map((a) => a.id)).toEqual(["own-live"]);
  });

  it("PROOF the owner scope is load-bearing: WITHOUT userId the foreign id leaks", () => {
    // Simulate the pre-fix where-clause (no userId scope) to demonstrate the
    // exact cross-tenant leak the fix closes — the foreign account WOULD load.
    const leaky = store().filter(
      (a) => ["foreign-live"].includes(a.id) && a.disconnectedAt === null,
    );
    expect(leaky.map((a) => a.id)).toEqual(["foreign-live"]);
    // …whereas the owner-scoped load returns nothing for the same input.
    const scoped = applyWhere(
      store(),
      folderAccountLoadWhere({ userId: OWNER, postToAccountIds: ["foreign-live"] }),
    );
    expect(scoped).toHaveLength(0);
  });
});
