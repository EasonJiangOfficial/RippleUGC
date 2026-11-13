import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { PlanInput, PlanResult } from "../plan-groups";

interface Group { id: string; userId: string; label: string | null; videoId: string | null }
interface Link { id: string; unifiedVideoId: string; platformPostId: string; manualOverride: boolean }
interface Post {
  id: string; platform: string; platformPostId: string; caption: string | null;
  connectedAccountId: string; connectedAccount: { userId: string; platform: string; campaignId: string | null; username: string };
  postedAt: Date; createdAt: Date; viewCount: number; mediaType: string;
  facebookCrosspostTargetId: string | null; scheduledPostTargetId: string | null;
  manualEarningsOverride: number | null; excludeFromEarnings: boolean; markedIrrelevantAt: Date | null;
  hash: { hashValue: string; hashFailed: boolean } | null;
}

const store = vi.hoisted(() => ({
  groups: new Map<string, Group>(), links: new Map<string, Link>(), posts: new Map<string, Post>(),
  exclusions: [] as { platformPostIdA: string; platformPostIdB: string }[],
  locks: new Map<string, Promise<void>>(), lockOrder: [] as string[],
  onLock: null as ((id: string) => void) | null,
  onCreateLink: null as ((data: Omit<Link, "id">) => void) | null,
  failWrite: 0, writes: 0, sequence: 0,
}));

vi.mock("@/lib/prisma", () => {
  // FIFO row mutexes held until commit/rollback. Undo only this transaction's
  // writes so a rollback cannot erase a disjoint concurrent transaction.
  function client(held: (() => void)[] | null, undo: (() => void)[]) {
    function write() {
      if (store.failWrite && --store.failWrite === 0) throw Object.assign(new Error("unique"), { code: "P2002" });
      store.writes++;
      undo.push(() => { store.writes--; });
    }
    const linksOf = (id: string) => [...store.links.values()].filter(l => l.unifiedVideoId === id);
    const groupRow = (g: Group) => ({ ...g, links: linksOf(g.id).map(l => ({ ...l, platformPost: store.posts.get(l.platformPostId)! })) });
    const matches = (l: Link, w: any) => (!w.id || (typeof w.id === "string" ? l.id === w.id : w.id.in.includes(l.id)))
      && (!w.unifiedVideoId || l.unifiedVideoId === w.unifiedVideoId)
      && (w.manualOverride === undefined || l.manualOverride === w.manualOverride);
    return {
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join("?");
        if (sql.includes('FROM "UnifiedVideoLink"')) {
          if (sql.includes("GROUP BY")) return [...store.groups.values()]
            .filter(g => g.userId === values[0] && new Set(linksOf(g.id)
              .map(l => store.posts.get(l.platformPostId)!.connectedAccount.campaignId).filter(Boolean)).size > 1)
            .map(g => ({ id: g.id }));
          return linksOf(values[0] as string).map(l => ({ ...l,
            manualEarningsOverride: store.posts.get(l.platformPostId)!.manualEarningsOverride,
            overrideSource: null, campaignId: store.posts.get(l.platformPostId)!.connectedAccount.campaignId,
          }));
        }
        if (!held) throw new Error("lock outside transaction");
        if (sql.includes('FROM "PlatformPost"')) expect(sql).toContain("FOR NO KEY UPDATE");
        const isGroup = strings.join("?").includes('FROM "UnifiedVideo"');
        const ids = (Array.isArray(values[0]) ? values[0] : [values[0]]) as string[];
        expect(ids.length).toBeGreaterThan(0); // Never issue ANY([]).
        for (const id of [...ids].sort()) {
          const key = `${isGroup ? "group" : "post"}:${id}`;
          const previous = store.locks.get(key) ?? Promise.resolve();
          let release!: () => void;
          const mine = new Promise<void>(r => { release = r; });
          store.locks.set(key, previous.then(() => mine));
          await previous;
          held.push(release);
          store.lockOrder.push(key);
          store.onLock?.(id);
        }
        return ids.flatMap(id => {
          const row = isGroup ? store.groups.get(id) : store.posts.get(id);
          return row ? [{ ...row }] : [];
        });
      },
      $executeRawUnsafe: async (sql: string) => { expect(sql).toBe("SET TRANSACTION READ ONLY"); },
      platformPost: {
        findMany: async ({ where, orderBy }: any) => {
          if (!where.id?.in) expect(orderBy).toEqual({ id: "asc" });
          return [...store.posts.values()].sort((a, b) => a.id.localeCompare(b.id)).filter(p => {
          const link = store.links.get(p.id);
          return (!where.id?.in || where.id.in.includes(p.id))
            && (!where.id?.notIn || !where.id.notIn.includes(p.id))
            && (!where.connectedAccount?.userId || p.connectedAccount.userId === where.connectedAccount.userId)
            && (!where.mediaType?.in || where.mediaType.in.includes(p.mediaType))
            && (!where.postedAt?.gte || p.postedAt >= where.postedAt.gte)
            && (where.scheduledPostTargetId !== null || p.scheduledPostTargetId === null)
            && (where.facebookCrosspostTargetId !== null || p.facebookCrosspostTargetId === null)
            && (!where.unifiedVideoLink || where.unifiedVideoLink.unifiedVideoId.in.includes(link?.unifiedVideoId));
        }).map(p => ({ ...p, unifiedVideoLink: store.links.has(p.id) ? { ...store.links.get(p.id)! } : null }));
        },
      },
      matchExclusion: { findMany: async ({ where, orderBy }: any) => {
        if (!where.platformPostIdA) expect(orderBy).toEqual({ id: "asc" });
        return store.exclusions.filter(e => (!where.platformPostIdA || where.platformPostIdA.in.includes(e.platformPostIdA))
          && (!where.platformPostIdB || where.platformPostIdB.in.includes(e.platformPostIdB)));
      } },
      unifiedVideo: {
        findMany: async ({ where, select, orderBy }: any) => {
          if (select.id && select.label && !select.links) expect(orderBy).toEqual({ id: "asc" });
          return [...store.groups.values()].filter(g =>
          (!where.id || where.id.in.includes(g.id)) && (!where.userId || where.userId === g.userId)
          && (where.label !== null || g.label === null) && (where.videoId !== null || g.videoId === null))
          .map(g => ({ ...groupRow(g), _count: { links: linksOf(g.id).length } }));
        },
        findUnique: async ({ where }: any) => store.groups.has(where.id) ? groupRow(store.groups.get(where.id)!) : null,
        create: async ({ data }: any) => {
          write();
          const group = { id: `new-${++store.sequence}`, label: null, videoId: null, ...data };
          store.groups.set(group.id, group);
          undo.push(() => { store.groups.delete(group.id); });
          return group;
        },
        delete: async ({ where }: any) => {
          write();
          const group = store.groups.get(where.id)!;
          const links = linksOf(where.id);
          store.groups.delete(where.id);
          for (const link of links) store.links.delete(link.platformPostId);
          undo.push(() => {
            store.groups.set(group.id, group);
            for (const link of links) store.links.set(link.platformPostId, link);
          });
          return group;
        },
      },
      unifiedVideoLink: {
        count: async ({ where }: any) => linksOf(where.unifiedVideoId).length,
        create: async ({ data }: any) => {
          store.onCreateLink?.(data);
          if (store.links.has(data.platformPostId)) throw Object.assign(new Error("unique"), { code: "P2002" });
          write();
          const link = { id: `link-${++store.sequence}`, ...data };
          store.links.set(link.platformPostId, link);
          undo.push(() => { store.links.delete(link.platformPostId); });
          return link;
        },
        updateMany: async ({ where, data }: any) => {
          const links = [...store.links.values()].filter(l => matches(l, where));
          for (const link of links) {
            write();
            store.links.set(link.platformPostId, { ...link, ...data });
            undo.push(() => { store.links.set(link.platformPostId, link); });
          }
          return { count: links.length };
        },
        deleteMany: async ({ where }: any) => {
          const links = [...store.links.values()].filter(l => matches(l, where));
          for (const link of links) {
            write();
            store.links.delete(link.platformPostId);
            undo.push(() => { store.links.set(link.platformPostId, link); });
          }
          return { count: links.length };
        },
      },
    };
  }
  return { prisma: {
    ...client(null, []),
    $disconnect: vi.fn(async () => {}),
    $transaction: async (fn: (tx: any) => Promise<unknown>) => {
      const held: (() => void)[] = [], undo: (() => void)[] = [];
      try { return await fn(client(held, undo)); }
      catch (error) { for (const revert of undo.reverse()) revert(); throw error; }
      finally { for (const release of held.reverse()) release(); }
    },
  } };
});
vi.mock("../hash", () => ({ generateHashes: vi.fn() }));
vi.mock("../link-scheduled", () => ({ linkFromScheduledPosts: vi.fn() }));
vi.mock("@/lib/queue", () => ({ matchQueue: { add: vi.fn(), client: Promise.resolve({ defineCommand: vi.fn(), runCommand: vi.fn(async () => "OK") }) } }));

import { prisma } from "@/lib/prisma";
import { loadPlanInput } from "../plan-input";
import { planGroups } from "../plan-groups";
import { applyPlan } from "../apply-plan";
import { runUserMatching } from "../run-user-matching";

const NOW = new Date("2026-11-12T12:00:00Z");
const USER = "creator";
function group(id: string, extra: Partial<Group> = {}) {
  store.groups.set(id, { id, userId: USER, label: null, videoId: null, ...extra });
}
function post(id: string, platform: string, groupId: string | null = null, extra: Partial<Post> = {}) {
  const p: Post = {
    id, platform, platformPostId: `provider-${id}`, caption: "the same original video",
    connectedAccountId: `account-${platform}`,
    connectedAccount: { userId: USER, platform, campaignId: "deal-a", username: "creator" },
    postedAt: new Date("2026-11-11T12:00:00Z"), createdAt: new Date("2026-11-11T12:00:00Z"),
    viewCount: 100, mediaType: "VIDEO", facebookCrosspostTargetId: null, scheduledPostTargetId: null,
    manualEarningsOverride: null, excludeFromEarnings: false, markedIrrelevantAt: null,
    hash: { hashValue: "0000000000000000", hashFailed: false }, ...extra,
  };
  store.posts.set(id, p);
  if (groupId) {
    if (!store.groups.has(groupId)) group(groupId);
    store.links.set(id, { id: `link-${id}`, platformPostId: id, unifiedVideoId: groupId, manualOverride: false });
  }
  return p;
}
const snapshot = async () => (await loadPlanInput(prisma, USER, NOW)).input;
const memberships = () => [...store.groups.keys()].map(id => [...store.links.values()]
  .filter(l => l.unifiedVideoId === id).map(l => l.platformPostId).sort()).filter(ids => ids.length).sort((a, b) => a[0].localeCompare(b[0]));
const links = () => [...store.links.values()].sort((a, b) => a.platformPostId.localeCompare(b.platformPostId));
function crossed() {
  post("a-ig", "INSTAGRAM", "G1");
  post("a-tt", "TIKTOK", "G1");
  post("a-fb", "FACEBOOK");
  post("b-fb", "FACEBOOK", "G1", { postedAt: new Date("2026-11-08"), caption: "another completely separate subject", hash: { hashValue: "ffffffffffffffff", hashFailed: false } });
}
function explicitPlan(clusters: string[][], changed: string[]): PlanResult {
  return { clusters, changed, counters: { clustersChanged: 0, linksMoved: 0, linksRemoved: 0, linksCreated: 0, hardRule: 0, ambiguousDropped: 0 }, followUp: false, edges: [] };
}

beforeEach(() => {
  store.groups.clear(); store.posts.clear(); store.links.clear(); store.locks.clear();
  store.exclusions = []; store.lockOrder = []; store.onLock = null; store.onCreateLink = null;
  store.writes = 0; store.failWrite = 0; store.sequence = 0;
  vi.stubEnv("MATCH_PLANNER", "on");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("applyPlan runtime acceptance", () => {
  it.each(["move", "standalone"])("a kept group never loses a member: %s", async (kind) => {
    post("a", "INSTAGRAM", "kept");
    post("stay", "YOUTUBE", "kept");
    group("kept", { videoId: "published" });
    post("b", "TIKTOK", "dest"); post("c", "FACEBOOK", "dest");
    group("dest", { videoId: "other-video" });
    const input = await snapshot();
    const before = structuredClone(links());
    const plan = kind === "move" ? explicitPlan([["a", "b", "c"]], ["a"])
      : explicitPlan([], ["a"]);
    const result = await applyPlan(USER, input, plan);
    expect(result.skippedStale).toBe(1);
    expect(links()).toEqual(before);
    expect(store.writes).toBe(0);
  });

  it("rejects a destination whose sibling could not be removed", async () => {
    post("a", "INSTAGRAM", "G"); post("b", "TIKTOK", "G");
    post("c", "YOUTUBE", "G"); post("d", "FACEBOOK");
    const input = await snapshot();
    store.failWrite = 1; // The sibling's phase-one unlink fails.
    const result = await applyPlan(USER, input, explicitPlan([["a", "b", "d"]], ["c", "d"]));
    expect(result.skippedStale).toBe(2);
    expect(store.links.has("d")).toBe(false);
    expect(memberships()).toEqual([["a", "b", "c"]]);
    expect(store.writes).toBe(0);
  });

  it.each(["attach-error", "impure"])("restores a detached cluster and preserves its partner after %s", async (failure) => {
    post("a", "INSTAGRAM", "target"); post("b", "YOUTUBE", "target");
    post("move", "TIKTOK", "source"); post("partner", "FACEBOOK", "source");
    const input = await snapshot();
    let targetLocks = 0;
    store.onLock = id => {
      if (id === "target" && ++targetLocks === 2) {
        if (failure === "attach-error") store.failWrite = 1;
        else post("intruder", "FACEBOOK", "target");
      }
    };
    const result = await applyPlan(USER, input, explicitPlan([["a", "b", "move"]], ["move"]));
    expect(result).toMatchObject({ clustersApplied: 0, skippedStale: 1, linksRemoved: 0, groupsDeleted: 0 });
    expect(store.links.get("move")!.unifiedVideoId).toBe("source");
    expect(store.links.get("partner")!.unifiedVideoId).toBe("source");
  });

  it("restores a member into its source when the source is published between detach and compensation", async () => {
    post("a", "INSTAGRAM", "target"); post("b", "YOUTUBE", "target");
    post("move", "TIKTOK", "source"); post("partner", "FACEBOOK", "source");
    const input = await snapshot();
    let locks = 0;
    store.onLock = id => {
      if (id === "target" && ++locks === 2) {
        expect(store.links.has("move")).toBe(false);
        store.groups.get("source")!.videoId = "published-mid-run";
        store.failWrite = 1;
      }
    };
    const result = await applyPlan(USER, input, explicitPlan([["a", "b", "move"]], ["move"]));
    expect(result).toMatchObject({ clustersApplied: 0, skippedStale: 1, linksRemoved: 0, groupsDeleted: 0 });
    expect(store.groups.get("source")!.videoId).toBe("published-mid-run");
    expect(store.links.get("move")?.unifiedVideoId).toBe("source");
    expect(store.links.get("partner")?.unifiedVideoId).toBe("source");
  });

  it("rolls back every removal when a leaving sibling's CAS fails", async () => {
    post("a", "INSTAGRAM", "target"); post("b", "YOUTUBE", "target"); post("c", "FACEBOOK", "target");
    post("x", "TIKTOK", "source"); post("y", "TIKTOK", "source");
    const input = await snapshot(), before = structuredClone(links());
    store.failWrite = 2;
    const result = await applyPlan(USER, input, explicitPlan([["a", "b", "c", "x", "y"]], ["x", "y"]));
    expect(result).toMatchObject({ clustersApplied: 0, skippedStale: 1, linksRemoved: 0 });
    expect(links()).toEqual(before);
    expect(store.writes).toBe(0);
  });

  it("does not sweep a source when compensation cannot restore a newly protected member", async () => {
    post("a", "INSTAGRAM", "target"); post("b", "YOUTUBE", "target");
    post("move", "TIKTOK", "source"); post("partner", "FACEBOOK", "source");
    const input = await snapshot();
    let locks = 0;
    store.onLock = id => {
      if (id === "target" && ++locks === 2) store.posts.get("move")!.scheduledPostTargetId = "published";
    };
    const result = await applyPlan(USER, input, explicitPlan([["a", "b", "move"]], ["move"]));
    expect(result).toMatchObject({ skippedStale: 1, groupsDeleted: 0 });
    expect(store.links.get("partner")!.unifiedVideoId).toBe("source");
    expect(store.links.has("move")).toBe(false);
  });

  it("never removes a scheduled leg loaded from an auto group", async () => {
    post("recent", "INSTAGRAM", "source");
    post("scheduled", "TIKTOK", "source", { scheduledPostTargetId: "published" });
    post("a", "YOUTUBE", "target"); post("b", "FACEBOOK", "target");
    const input = await snapshot(), before = structuredClone(links());
    await applyPlan(USER, input, explicitPlan([["a", "b", "scheduled"]], ["scheduled"]));
    expect(links()).toEqual(before);
    expect(store.writes).toBe(0);
  });

  it.each(["deal", "exclusion"])("rechecks a new %s after detach and restores only a compatible source", async (change) => {
    post("a", "INSTAGRAM", "target"); post("b", "YOUTUBE", "target");
    post("move", "TIKTOK", "source"); post("partner", "FACEBOOK", "source");
    const input = await snapshot();
    let locks = 0;
    store.onLock = id => {
      if (id === "target" && ++locks === 2) {
        if (change === "deal") store.posts.get("move")!.connectedAccount.campaignId = "new-deal";
        else store.exclusions.push({ platformPostIdA: "a", platformPostIdB: "move" });
      }
    };
    const result = await applyPlan(USER, input, explicitPlan([["a", "b", "move"]], ["move"]));
    expect(result).toMatchObject({ skippedStale: 1, linksRemoved: change === "deal" ? 1 : 0, clustersApplied: 0 });
    expect(store.links.get("move")?.unifiedVideoId).toBe(change === "deal" ? undefined : "source");
  });

  it.each([false, true])("does not compensate m into G after G gains b (excluded=%s)", async (excluded) => {
    post("a", "INSTAGRAM", "G"); post("m", "TIKTOK", "G");
    post("b", "YOUTUBE"); post("n", "FACEBOOK");
    if (excluded) store.exclusions.push({ platformPostIdA: "b", platformPostIdB: "m" });
    const input = await snapshot();
    let locks = 0;
    store.onLock = id => {
      if (id === "n" && ++locks === 2) store.posts.get("n")!.excludeFromEarnings = true;
    };
    const result = await applyPlan(USER, input, explicitPlan([["a", "b"], ["m", "n"]], ["b", "m", "n"]));
    expect(result).toMatchObject({ clustersApplied: 1, skippedStale: 1, linksRemoved: 1 });
    expect(memberships()).toEqual([["a", "b"]]);
    expect(store.links.has("m")).toBe(false);
  });

  it("rechecks exclusions against the source's live members before compensation", async () => {
    post("a", "INSTAGRAM", "target"); post("b", "YOUTUBE", "target");
    post("move", "TIKTOK", "source"); post("partner", "FACEBOOK", "source");
    const input = await snapshot();
    let locks = 0;
    store.onLock = id => {
      if (id === "target" && ++locks === 2) {
        store.exclusions.push({ platformPostIdA: "move", platformPostIdB: "partner" });
        store.failWrite = 1;
      }
    };
    const result = await applyPlan(USER, input, explicitPlan([["a", "b", "move"]], ["move"]));
    expect(result).toMatchObject({ skippedStale: 1, linksRemoved: 1 });
    expect(store.links.has("move")).toBe(false);
  });

  it("a P2002 restoring one member does not roll back or skip its siblings", async () => {
    post("a", "INSTAGRAM", "target"); post("b", "YOUTUBE", "target"); post("c", "FACEBOOK", "target");
    for (const id of ["x", "y", "z"]) post(id, "TIKTOK", "source");
    group("target", { videoId: "published" }); // Prefer target over an equal-size source.
    const input = await snapshot();
    let locks = 0;
    store.onLock = id => {
      if (id === "target" && ++locks === 2) {
        post("intruder", "FACEBOOK", "target"); // Reject attach without a write.
        store.failWrite = 2; // Restore x, fail y, then restore z.
      }
    };
    const result = await applyPlan(USER, input, explicitPlan([["a", "b", "c", "x", "y", "z"]], ["x", "y", "z"]));
    expect(result).toMatchObject({ skippedStale: 1, linksRemoved: 1, groupsDeleted: 0 });
    expect(store.links.get("x")?.unifiedVideoId).toBe("source");
    expect(store.links.has("y")).toBe(false);
    expect(store.links.get("z")?.unifiedVideoId).toBe("source");
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("compensation-stale="), expect.objectContaining({ code: "P2002" }));
  });

  it.each(["source", "elsewhere"])("reconciles the removed count when a P2002 restore finds a concurrent link in %s", async (destination) => {
    post("a", "INSTAGRAM", "target"); post("b", "YOUTUBE", "target"); post("c", "FACEBOOK", "target");
    for (const id of ["x", "y", "z"]) post(id, "TIKTOK", "source");
    group("target", { videoId: "published" });
    group("elsewhere", { videoId: "another-video" });
    const input = await snapshot();
    let locks = 0;
    store.onLock = id => {
      if (id === "target" && ++locks === 2) post("intruder", "FACEBOOK", "target");
    };
    store.onCreateLink = data => {
      if (data.platformPostId === "y" && data.unifiedVideoId === "source") {
        store.onCreateLink = null;
        store.links.set("y", { id: "concurrent-y", platformPostId: "y", unifiedVideoId: destination, manualOverride: false });
      }
    };
    const result = await applyPlan(USER, input, explicitPlan([["a", "b", "c", "x", "y", "z"]], ["x", "y", "z"]));
    expect(result).toMatchObject({ skippedStale: 1, linksRemoved: 0, linksMoved: 0, linksCreated: 0, groupsDeleted: 0 });
    expect(store.links.get("x")?.unifiedVideoId).toBe("source");
    expect(store.links.get("y")?.unifiedVideoId).toBe(destination);
    expect(store.links.get("z")?.unifiedVideoId).toBe("source");
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("compensation-stale=y"), expect.objectContaining({ code: "P2002" }));
  });

  it.each(["snapshot", "after-lock"])("skips an Instagram split from a crosspost group detected at %s", async (timing) => {
    post("i1", "INSTAGRAM", "G"); post("i2", "INSTAGRAM", "G");
    post("a", "TIKTOK", "target"); post("b", "YOUTUBE", "target");
    const addCrosspost = () => { post("fb2", "FACEBOOK", "G").connectedAccount.platform = "INSTAGRAM"; };
    if (timing === "snapshot") addCrosspost();
    const input = await snapshot();
    if (timing === "after-lock") store.onLock = () => { store.onLock = null; addCrosspost(); };
    const result = await applyPlan(USER, input, explicitPlan([["a", "b", "i2"]], ["i2"]));
    expect(result).toMatchObject({ skippedStale: 1, clustersApplied: 0, linksRemoved: 0, linksMoved: 0 });
    expect(memberships()).toEqual([["a", "b"], ["fb2", "i1", "i2"]]);
    expect(store.writes).toBe(0);
  });

  it("creates a new group instead of reusing a foreign crosspost destination", async () => {
    post("a", "TIKTOK", "G"); post("b", "INSTAGRAM");
    const hidden = post("hidden", "FACEBOOK", "G");
    hidden.connectedAccount.platform = "INSTAGRAM";
    const result = await applyPlan(USER, await snapshot(), explicitPlan([["a", "b"]], ["b"]));
    expect(result).toMatchObject({ clustersApplied: 1, groupsCreated: 1, linksMoved: 1, groupsDeleted: 0 });
    expect(store.links.get("a")?.unifiedVideoId).toBe(store.links.get("b")?.unifiedVideoId);
    expect(store.links.get("a")?.unifiedVideoId).not.toBe("G");
    expect(store.links.get("hidden")?.unifiedVideoId).toBe("G");
  });

  it("an all-ungrouped cluster applies without an empty raw lock query", async () => {
    post("a", "INSTAGRAM"); post("b", "TIKTOK");
    const result = await applyPlan(USER, await snapshot(), explicitPlan([["a", "b"]], ["a", "b"]));
    expect(result.clustersApplied).toBe(1);
    expect(store.lockOrder).toEqual(["post:a", "post:b"]);
  });

  it("preserves a filtered crosspost singleton with no reliable IG parent relation (F3 discrepancy)", async () => {
    post("a", "INSTAGRAM", "target"); post("b", "YOUTUBE", "target");
    post("ig", "INSTAGRAM", "source");
    const hidden = post("hidden", "FACEBOOK", "source");
    hidden.connectedAccount.platform = "INSTAGRAM";
    const result = await applyPlan(USER, await snapshot(), explicitPlan([["a", "b", "ig"]], ["ig"]));
    expect(result).toMatchObject({ clustersApplied: 0, skippedStale: 1, groupsDeleted: 0 });
    expect(store.links.get("ig")!.unifiedVideoId).toBe("source");
    expect(store.links.get("hidden")!.unifiedVideoId).toBe("source");
    expect(store.writes).toBe(0);
  });

  it("silently skips frozen clusters before applying the cap", async () => {
    post("a", "INSTAGRAM", "frozen", { excludeFromEarnings: true });
    post("b", "TIKTOK", "frozen");
    post("c", "INSTAGRAM"); post("d", "TIKTOK");
    const result = await applyPlan(USER, await snapshot(), explicitPlan([["a", "b"], ["c", "d"]], ["a", "c"]), { maxClusters: 1 });
    expect(result).toMatchObject({ skippedStale: 0, capped: 0, clustersApplied: 1 });
    expect(store.links.get("a")!.unifiedVideoId).toBe("frozen");
    expect(store.links.get("c")!.unifiedVideoId).toBe(store.links.get("d")!.unifiedVideoId);
  });

  it("crossed group fixed, then a second run is a no-op", async () => {
    crossed();
    const result = await runUserMatching(USER, { now: NOW });
    expect(result.counters).toMatchObject({ skippedStale: 0, linksCreated: 1, linksRemoved: 1 });
    expect(memberships()).toEqual([["a-fb", "a-ig", "a-tt"]]);
    expect(store.links.has("b-fb")).toBe(false);
    expect(planGroups(await snapshot()).changed).toEqual([]);
    const writes = store.writes, before = links();
    await runUserMatching(USER, { now: NOW });
    expect(store.writes).toBe(writes);
    expect(links()).toEqual(before);
  });

  it.each(["manual", "labelled", "earnings", "excluded", "irrelevant"])("manual, labelled and locked are untouched: %s", async (protection) => {
    crossed();
    const p = store.posts.get("a-ig")!;
    if (protection === "manual") store.links.get(p.id)!.manualOverride = true;
    if (protection === "labelled") store.groups.get("G1")!.label = "keep this";
    if (protection === "earnings") p.manualEarningsOverride = 0;
    if (protection === "excluded") p.excludeFromEarnings = true;
    if (protection === "irrelevant") p.markedIrrelevantAt = NOW;
    const before = structuredClone(links());
    const result = await runUserMatching(USER, { now: NOW });
    expect(result.counters!.skippedStale).toBe(0);
    expect(links()).toEqual(before);
    expect(store.writes).toBe(0);
  });

  it("stale CAS skipped using the onLock hook, with no partial cluster writes", async () => {
    post("a", "INSTAGRAM", "G1"); post("b", "TIKTOK"); group("other", { label: "replacement" });
    const input = await snapshot();
    store.onLock = () => { store.onLock = null; store.links.get("a")!.unifiedVideoId = "other"; };
    const result = await applyPlan(USER, input, planGroups(input));
    expect(result).toMatchObject({ skippedStale: 1, clustersApplied: 0, groupsDeleted: 1 });
    expect(store.writes).toBe(1); // The now-empty original group is swept.
    expect(store.links.has("b")).toBe(false);
  });

  it.each(["manual", "labelled", "earnings", "excluded", "irrelevant", "video", "scheduled"])("rechecks %s protection acquired after load", async (protection) => {
    post("a", "INSTAGRAM", "G1"); post("b", "TIKTOK");
    const input = await snapshot();
    store.onLock = () => {
      store.onLock = null;
      if (protection === "scheduled") store.posts.get("a")!.scheduledPostTargetId = "published";
      if (protection === "manual") store.links.get("a")!.manualOverride = true;
      if (protection === "labelled") store.groups.get("G1")!.label = "new label";
      if (protection === "video") store.groups.get("G1")!.videoId = "published";
      if (protection === "earnings") store.posts.get("a")!.manualEarningsOverride = 5;
      if (protection === "excluded") store.posts.get("a")!.excludeFromEarnings = true;
      if (protection === "irrelevant") store.posts.get("a")!.markedIrrelevantAt = NOW;
    };
    expect((await applyPlan(USER, input, planGroups(input))).skippedStale).toBe(1);
    expect(store.writes).toBe(0);
  });

  it("P2002 counted as stale and the entire cluster rolls back, then later clusters continue", async () => {
    post("a", "INSTAGRAM"); post("b", "TIKTOK");
    post("c", "INSTAGRAM"); post("d", "TIKTOK");
    const input = await snapshot();
    store.failWrite = 3; // group + first link succeed, second link fails
    const result = await applyPlan(USER, input, explicitPlan([["a", "b"], ["c", "d"]], ["a", "b", "c", "d"]));
    expect(result).toMatchObject({ skippedStale: 1, clustersApplied: 1, groupsCreated: 1, linksCreated: 2 });
    expect(memberships()).toEqual([["c", "d"]]);
    expect(store.groups.size).toBe(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("stale=a"), expect.objectContaining({ code: "P2002" }));
  });

  it("an emptied auto group is deleted, while videoId and crosspost-backed groups are kept", async () => {
    for (const id of ["auto", "video", "cross"]) {
      post(`${id}-move`, "TIKTOK", id);
      post(`${id}-ig`, "INSTAGRAM", `dest-${id}`);
      post(`${id}-yt`, "YOUTUBE", `dest-${id}`);
    }
    group("video", { videoId: "published-video" });
    post("cross-stay", "INSTAGRAM", "cross");
    const crosspost = post("cross-hidden", "FACEBOOK", "cross");
    crosspost.connectedAccount.platform = "INSTAGRAM";
    // Explicit targets isolate cleanup and protect the published source group.
    const input = await snapshot();
    expect(input.posts.some(p => p.id === "cross-hidden")).toBe(false);
    // Destination videoIds ensure they win the specified preference.
    for (const id of ["auto", "video", "cross"]) group(`dest-${id}`, { videoId: `video-${id}` });
    const fresh = await snapshot();
    const clusters = ["auto", "video", "cross"].map(id => [`${id}-move`, `${id}-ig`, `${id}-yt`]);
    const result = await applyPlan(USER, fresh, explicitPlan(clusters, clusters.flat()));
    expect(result.groupsDeleted).toBe(1);
    expect(store.groups.has("auto")).toBe(false);
    expect(store.groups.has("video")).toBe(true);
    expect(store.groups.has("cross")).toBe(true);
    expect(store.links.get("cross-hidden")!.unifiedVideoId).toBe("cross");
    expect(store.links.get("cross-stay")!.unifiedVideoId).toBe("cross");
  });

  it("planner runs the legacy splitter before loading, including LABELLED mixed-deal groups", async () => {
    for (const gid of ["auto", "labelled"]) {
      for (const [suffix, platform, deal] of [["a-ig", "INSTAGRAM", "a"], ["a-tt", "TIKTOK", "a"], ["b-ig", "INSTAGRAM", "b"], ["b-tt", "TIKTOK", "b"]]) {
        const p = post(`${gid}-${suffix}`, platform, gid);
        p.connectedAccount.campaignId = deal;
        if (gid === "labelled") p.postedAt = new Date("2026-11-01");
      }
    }
    store.groups.get("labelled")!.label = "Human selection";
    const result = await runUserMatching(USER, { now: NOW });
    expect(result.counters!.skippedStale).toBe(0);
    expect(console.error).not.toHaveBeenCalled();
    expect(memberships()).toContainEqual(["auto-a-ig", "auto-a-tt"]);
    expect(memberships()).toContainEqual(["auto-b-ig", "auto-b-tt"]);
    expect(memberships()).toContainEqual(["labelled-a-ig", "labelled-a-tt"]);
    expect(memberships()).toContainEqual(["labelled-b-ig", "labelled-b-tt"]);
    expect(links().filter(l => l.unifiedVideoId === "labelled")).toHaveLength(2);
    expect(planGroups(await snapshot()).changed).toEqual([]);
  });

  it("the cap is logged for every skipped cluster in smallest-post-id order", async () => {
    for (const id of ["a", "b", "c", "d", "e", "f"]) post(id, "INSTAGRAM");
    const result = await applyPlan(USER, await snapshot(), explicitPlan([["f", "e"], ["d", "c"], ["b", "a"]], ["a", "c", "e"]), { maxClusters: 1 });
    expect(result).toMatchObject({ capped: 2, clustersApplied: 1 });
    expect(memberships()).toEqual([["a", "b"]]);
    expect(console.log).toHaveBeenCalledWith(`[match-plan] user=${USER} capped=c`);
    expect(console.log).toHaveBeenCalledWith(`[match-plan] user=${USER} capped=e`);
  });

  it("applies the newest cluster first using its latest member, then breaks ties by smallest id", async () => {
    for (const id of ["a", "b", "c", "d", "e", "f"]) post(id, "INSTAGRAM");
    store.posts.get("d")!.postedAt = NOW;
    store.posts.get("f")!.postedAt = NOW;
    const result = await applyPlan(USER, await snapshot(), explicitPlan([["f", "e"], ["b", "a"], ["d", "c"]], ["a", "c", "e"]), { maxClusters: 1 });
    expect(result).toMatchObject({ capped: 2, clustersApplied: 1 });
    expect(memberships()).toEqual([["c", "d"]]);
    expect(vi.mocked(console.log).mock.calls.map(([line]) => line)).toEqual([
      `[match-plan] user=${USER} capped=e`, `[match-plan] user=${USER} capped=a`,
    ]);
  });

  it("a capped sibling stays linked and makes the destination impure", async () => {
    post("a", "INSTAGRAM", "G"); post("b", "TIKTOK", "G");
    post("c", "YOUTUBE", "G", { postedAt: new Date("2026-11-01") });
    post("d", "FACEBOOK", null, { postedAt: new Date("2026-11-01") });
    post("e", "FACEBOOK");
    const result = await applyPlan(USER, await snapshot(), explicitPlan([["a", "b", "e"], ["c", "d"]], ["a", "b", "c", "d", "e"]), { maxClusters: 1 });
    expect(result).toMatchObject({ capped: 1, skippedStale: 1, clustersApplied: 0 });
    expect(memberships()).toEqual([["a", "b", "c"]]);
    expect(store.writes).toBe(0);
    expect(store.links.has("c")).toBe(true);
    expect(store.links.has("d")).toBe(false);
  });

  it("sweeps old singleton auto groups but keeps labelled, published, manual, locked and other-user groups", async () => {
    for (const id of ["auto", "labelled", "video", "manual", "earnings", "excluded", "irrelevant", "other"]) {
      post(id, "INSTAGRAM", id, { postedAt: new Date("2026-01-01") });
    }
    group("labelled", { label: "keep" });
    group("video", { videoId: "published" });
    group("other", { userId: "someone-else" });
    store.links.get("manual")!.manualOverride = true;
    store.posts.get("earnings")!.manualEarningsOverride = 0;
    store.posts.get("excluded")!.excludeFromEarnings = true;
    store.posts.get("irrelevant")!.markedIrrelevantAt = NOW;
    const input = await snapshot();
    expect(input.posts).toEqual([]);
    const result = await applyPlan(USER, input, explicitPlan([], []));
    expect(result).toMatchObject({ groupsDeleted: 1, linksRemoved: 1, skippedStale: 0 });
    expect([...store.groups.keys()].sort()).toEqual(["earnings", "excluded", "irrelevant", "labelled", "manual", "other", "video"]);
  });

  it("rechecks sweep candidates under the group lock", async () => {
    post("old", "INSTAGRAM", "G", { postedAt: new Date("2026-01-01") });
    store.onLock = () => { store.onLock = null; store.posts.get("old")!.excludeFromEarnings = true; };
    const result = await applyPlan(USER, await snapshot(), explicitPlan([], []));
    expect(result.groupsDeleted).toBe(0);
    expect(store.links.has("old")).toBe(true);
    expect(store.writes).toBe(0);
  });

  it("allows a destination's filtered Instagram-to-Facebook crosspost", async () => {
    post("a", "INSTAGRAM", "G"); post("b", "TIKTOK");
    const hidden = post("hidden", "FACEBOOK", "G");
    hidden.connectedAccount.platform = "INSTAGRAM";
    const result = await applyPlan(USER, await snapshot(), explicitPlan([["a", "b"]], ["b"]));
    expect(result).toMatchObject({ clustersApplied: 1, skippedStale: 0, linksCreated: 1 });
    expect(memberships()).toEqual([["a", "b", "hidden"]]);
  });

  it("two concurrent applyPlan runs for one user end in the same links as one run", async () => {
    crossed();
    const input = await snapshot(), plan = planGroups(input);
    await applyPlan(USER, input, plan);
    const single = structuredClone(links());
    store.groups.clear(); store.posts.clear(); store.links.clear(); store.sequence = 0; store.writes = 0;
    crossed();
    await Promise.all([applyPlan(USER, input, plan), applyPlan(USER, input, plan)]);
    expect(links()).toEqual(single);
    expect(planGroups(await snapshot()).changed).toEqual([]);
    expect(store.lockOrder).toContain("group:G1");
  });

  it("two concurrent runs for unlinked posts create just one group", async () => {
    post("a", "INSTAGRAM"); post("b", "TIKTOK");
    const input = await snapshot(), plan = planGroups(input);
    const results = await Promise.all([applyPlan(USER, input, plan), applyPlan(USER, input, plan)]);
    expect(memberships()).toEqual([["a", "b"]]);
    expect(store.groups.size).toBe(1);
    expect(results.reduce((n, r) => n + r.skippedStale, 0)).toBe(1);
  });

  // Twin rows (one provider post) in two DIFFERENT groups freeze their node on
  // the first pass (plan-groups.ts: never guess between two groups). The sweep
  // removes the two singleton auto groups; the next pass joins all three; the
  // one after changes nothing.
  it("twin rows split across two singleton groups: frozen first, joined once swept, then stable", async () => {
    post("ig", "INSTAGRAM"); post("tt1", "TIKTOK", "G1");
    post("tt2", "TIKTOK", "G2", { platformPostId: "provider-tt1" });
    let input = await snapshot();
    await applyPlan(USER, input, planGroups(input));
    expect(memberships()).toEqual([]);
    input = await snapshot();
    await applyPlan(USER, input, planGroups(input));
    expect(memberships()).toEqual([["ig", "tt1", "tt2"]]);
    expect(planGroups(await snapshot()).changed).toEqual([]);
  });

  it("protects a manual crosspost omitted by the loader", async () => {
    crossed();
    const hidden = post("hidden", "FACEBOOK", "G1");
    hidden.connectedAccount.platform = "INSTAGRAM";
    store.links.get("hidden")!.manualOverride = true;
    const before = structuredClone(links());
    const input = await snapshot();
    const result = await applyPlan(USER, input, planGroups(input));
    expect(result.skippedStale).toBeGreaterThan(0);
    expect(links()).toEqual(before);
  });

  it("a stale standalone link is skipped without deleting its replacement", async () => {
    post("a", "INSTAGRAM", "old"); group("replacement", { label: "replacement" });
    const input = await snapshot();
    store.onLock = () => {
      store.onLock = null;
      store.links.get("a")!.unifiedVideoId = "replacement";
    };
    const result = await applyPlan(USER, input, explicitPlan([], ["a"]));
    expect(result).toMatchObject({ skippedStale: 1, linksRemoved: 0 });
    expect(store.links.get("a")!.unifiedVideoId).toBe("replacement");
    expect(store.writes).toBe(1); // Only the empty old group is swept.
  });

  it("cleanup preserves a singleton that becomes locked after its partner moves", async () => {
    post("move", "TIKTOK", "old"); post("stay", "FACEBOOK", "old");
    post("a", "INSTAGRAM", "target"); post("b", "YOUTUBE", "target");
    const input = await snapshot();
    let locks = 0;
    const before = { ...store.links.get("stay")! };
    store.onLock = id => {
      if (id === "old" && ++locks === 2) store.posts.get("stay")!.excludeFromEarnings = true;
    };
    const result = await applyPlan(USER, input, explicitPlan([["a", "b", "move"]], ["move"]));
    expect(result).toMatchObject({ linksMoved: 1, groupsDeleted: 0 });
    expect(store.links.get("stay")).toEqual(before);
    expect(store.groups.has("old")).toBe(true);
  });

  it("an arbitrary cluster error is counted as stale and does not stop later targets", async () => {
    for (const id of ["a", "b", "c", "d"]) post(id, "INSTAGRAM");
    const input = await snapshot();
    store.onLock = () => { store.onLock = null; throw new Error("read failed"); };
    const result = await applyPlan(USER, input, explicitPlan([["a", "b"], ["c", "d"]], ["a", "c"]));
    expect(result).toMatchObject({ skippedStale: 1, clustersApplied: 1 });
    expect(memberships()).toEqual([["c", "d"]]);
  });
});

it("loadPlanInput preserves the dry-run window, full groups, exclusions and crosspost filters", async () => {
  post("recent", "INSTAGRAM", "G1");
  post("outside", "TIKTOK", "G1", { postedAt: new Date("2026-09-01"), scheduledPostTargetId: "scheduled" });
  post("old-solo", "YOUTUBE", null, { postedAt: new Date("2026-09-01") });
  post("scheduled-solo", "TIKTOK", null, { scheduledPostTargetId: "scheduled" });
  post("crosspost-solo", "FACEBOOK", null, { facebookCrosspostTargetId: "cross" });
  post("image", "INSTAGRAM", null, { mediaType: "IMAGE" });
  const crosspost = post("hidden", "FACEBOOK", "G1");
  crosspost.connectedAccount.platform = "INSTAGRAM";
  store.exclusions = [{ platformPostIdA: "recent", platformPostIdB: "outside" }];
  const input: PlanInput = await snapshot();
  expect(input.posts.map(p => p.id).sort()).toEqual(["outside", "recent"]);
  expect(input.posts.find(p => p.id === "outside")!.locked).toBe(true);
  expect(input.exclusions).toEqual([["recent", "outside"]]);
  expect(input.groups).toEqual([{ id: "G1", closed: false, keepMembers: false }]);
});

it("dry-run groupsNow counts distinct group ids on window posts even when group metadata is missing", async () => {
  post("a", "INSTAGRAM", "present");
  post("b", "TIKTOK", "present");
  post("c", "YOUTUBE", "missing");
  store.groups.delete("missing");
  const loaded = await loadPlanInput(prisma, USER, NOW);
  expect(loaded.groupsNow).toBe(2);
  expect(loaded.input.groups).toHaveLength(1);
  const argv = process.argv;
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  try {
    process.argv = ["node", "match-recompute-dryrun.ts", USER];
    await import("../../../scripts/match-recompute-dryrun");
    await vi.waitFor(() => expect(console.log).toHaveBeenCalledWith(expect.stringContaining("groupsNow=2")));
    expect(store.writes).toBe(0);
  } finally { process.argv = argv; vi.useRealTimers(); }
});
