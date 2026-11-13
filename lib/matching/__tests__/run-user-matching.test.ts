import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  link: vi.fn(), hash: vi.fn(), hashMatch: vi.fn(), captionMatch: vi.fn(),
  split: vi.fn(), load: vi.fn(), plan: vi.fn(), apply: vi.fn(), add: vi.fn(),
  db: {},
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.db }));
vi.mock("../link-scheduled", () => ({ linkFromScheduledPosts: mocks.link }));
vi.mock("../hash", () => ({ generateHashes: mocks.hash }));
vi.mock("../match", () => ({ matchByHash: mocks.hashMatch }));
vi.mock("../caption-match", () => ({ matchByCaption: mocks.captionMatch }));
vi.mock("../split-mixed-groups", () => ({ splitMixedBucketGroups: mocks.split }));
vi.mock("../plan-input", () => ({ loadPlanInput: mocks.load }));
vi.mock("../plan-groups", () => ({ planGroups: mocks.plan }));
vi.mock("../apply-plan", () => ({ applyPlan: mocks.apply }));
vi.mock("@/lib/queue", () => ({ matchQueue: { add: mocks.add } }));

import { runUserMatching } from "../run-user-matching";

const now = new Date("2026-11-12T12:05:00Z");
const input = { posts: [], groups: [], exclusions: [], now: now.getTime() };
const plan = { clusters: [["a", "b"]], changed: ["a", "b"], followUp: false };
const counters = { clustersApplied: 1, skippedStale: 0, groupsCreated: 1, groupsDeleted: 0, linksCreated: 2, linksMoved: 0, linksRemoved: 0, capped: 0 };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("MATCH_PLANNER", "on");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.order = [];
  mocks.link.mockImplementation(async () => { mocks.order.push("link"); return { groupsCreated: 1, linksCreated: 2 }; });
  mocks.hash.mockImplementation(async () => { mocks.order.push("hash"); return { hashed: 3, failed: 4 }; });
  mocks.hashMatch.mockImplementation(async () => { mocks.order.push("hashMatch"); return { groupsCreated: 5, linksCreated: 6, groupsMerged: 7 }; });
  mocks.captionMatch.mockImplementation(async () => { mocks.order.push("captionMatch"); return { groupsCreated: 8, linksCreated: 9 }; });
  mocks.split.mockImplementation(async () => { mocks.order.push("split"); });
  mocks.load.mockImplementation(async () => { mocks.order.push("load"); return { input, rows: new Map() }; });
  mocks.plan.mockImplementation(() => { mocks.order.push("plan"); return plan; });
  mocks.apply.mockImplementation(async () => { mocks.order.push("apply"); return counters; });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("runUserMatching", () => {
  it.each([undefined, "off", "yes"])("MATCH_PLANNER=%s runs legacy, scheduled links then hashes then hash and caption match", async (value) => {
    vi.stubEnv("MATCH_PLANNER", value);
    expect(await runUserMatching("creator", { force: true, now, lane: "job" })).toEqual({ mode: "legacy" });
    expect(mocks.order).toEqual(["link", "hash", "hashMatch", "captionMatch"]);
    expect(mocks.link).toHaveBeenCalledExactlyOnceWith("creator");
    expect(mocks.hash).toHaveBeenCalledExactlyOnceWith("creator", { force: true });
    expect(mocks.hashMatch).toHaveBeenCalledExactlyOnceWith("creator");
    expect(mocks.captionMatch).toHaveBeenCalledExactlyOnceWith("creator");
    expect(vi.mocked(console.log).mock.calls.map(([line]) => line)).toEqual([
      "[match-worker] Scheduled post groups: 1, links: 2",
      "[match-worker] Hashed: 3, failed: 4",
      "[match-worker] Groups: 5, links: 6, merges: 7",
      "[match-worker] Caption-match groups: 8, links: 9",
    ]);
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.apply).not.toHaveBeenCalled();
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it("MATCH_PLANNER=on runs the planner and logs the required counters", async () => {
    vi.stubEnv("MATCH_PLANNER", "on");
    expect(await runUserMatching("creator", { force: false, now })).toEqual({ mode: "planner", counters, followUp: false });
    expect(mocks.order).toEqual(["link", "hash", "split", "load", "plan", "apply"]);
    expect(mocks.hash).toHaveBeenCalledExactlyOnceWith("creator", { force: false });
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith(mocks.db, "creator", now);
    expect(mocks.plan).toHaveBeenCalledExactlyOnceWith(input);
    expect(mocks.apply).toHaveBeenCalledExactlyOnceWith("creator", input, plan);
    expect(mocks.hashMatch).not.toHaveBeenCalled();
    expect(mocks.captionMatch).not.toHaveBeenCalled();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledExactlyOnceWith(
      "[match-plan] user=creator mode=planner changed=2 applied=1 stale=0 created=2 moved=0 removed=0 groupsCreated=1 groupsDeleted=0 capped=0 followUp=false",
    );
  });

  it("followUp enqueues a delayed job with the ten-minute user bucket", async () => {
    mocks.plan.mockReturnValue({ ...plan, followUp: true });
    const result = await runUserMatching("creator", { now });
    expect(result.followUp).toBe(true);
    expect(mocks.add).toHaveBeenCalledExactlyOnceWith("match-videos", { userId: "creator" }, {
      delay: 600_000, jobId: `match-followup-creator-${Math.floor(now.getTime() / 600_000)}`,
    });
    expect(mocks.add.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.apply.mock.invocationCallOrder[0]);
  });

  it("samples the default clock after hashing for the shared snapshot and follow-up bucket", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now);
      mocks.hash.mockImplementation(async () => { vi.setSystemTime(new Date(now.getTime() + 600_000)); });
      mocks.plan.mockReturnValue({ ...plan, followUp: true });
      await runUserMatching("creator");
      expect(mocks.load).toHaveBeenCalledWith(mocks.db, "creator", new Date(now.getTime() + 600_000));
      expect(mocks.add.mock.calls[0][2].jobId).toBe(`match-followup-creator-${Math.floor(now.getTime() / 600_000) + 1}`);
    } finally { vi.useRealTimers(); }
  });

  it.each(["link", "hash", "split"] as const)("planner continues after a %s failure", async (step) => {
    mocks[step].mockRejectedValue(new Error(`${step} unavailable`));
    await expect(runUserMatching("creator")).resolves.toMatchObject({ mode: "planner" });
    expect(mocks.load).toHaveBeenCalled();
    expect(mocks.apply).toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("error:"), expect.any(Error));
  });

  it.each(["link", "hash", "hashMatch", "captionMatch"] as const)("legacy job fails at %s so BullMQ can retry", async (step) => {
    vi.stubEnv("MATCH_PLANNER", undefined);
    mocks[step].mockRejectedValue(new Error(`${step} unavailable`));
    await expect(runUserMatching("creator", { lane: "job" })).rejects.toThrow(`${step} unavailable`);
    expect(mocks.order).toEqual(["link", "hash", "hashMatch", "captionMatch"].slice(0, ["link", "hash", "hashMatch", "captionMatch"].indexOf(step)));
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it.each([false, true])("legacy nightly preserves order and isolates each step (failures=%s)", async (fail) => {
    vi.stubEnv("MATCH_PLANNER", undefined);
    if (fail) {
      for (const step of ["hash", "captionMatch", "link"] as const) {
        mocks[step].mockImplementation(async () => { mocks.order.push(step); throw new Error(step); });
      }
    }
    await expect(runUserMatching("creator", { lane: "nightly", force: true })).resolves.toEqual({ mode: "legacy" });
    expect(mocks.order).toEqual(["hash", "captionMatch", "link"]);
    expect(mocks.hash).toHaveBeenCalledExactlyOnceWith("creator");
    expect(mocks.hashMatch).not.toHaveBeenCalled();
    expect(mocks.split).not.toHaveBeenCalled();
    if (fail) expect(vi.mocked(console.error).mock.calls.map(([message]) => message)).toEqual([
      "[auto-refresh-views] Hash generation error:",
      "[auto-refresh-views] Caption match error:",
      "[auto-refresh-views] Scheduled post linking error:",
    ]);
  });

  it("queues a follow-up for stale clusters without pending hashes or a cap", async () => {
    mocks.apply.mockResolvedValue({ ...counters, skippedStale: 1 });
    expect((await runUserMatching("creator", { now })).followUp).toBe(true);
    expect(mocks.add).toHaveBeenCalledExactlyOnceWith("match-videos", { userId: "creator" }, {
      delay: 600_000, jobId: `match-followup-creator-${Math.floor(now.getTime() / 600_000)}`,
    });
  });

  it("persists recovery before a writer death between detach and attach", async () => {
    mocks.load.mockResolvedValue({ input: { ...input, posts: [{ id: "a", groupId: "source" }] } });
    mocks.apply.mockRejectedValue(new Error("process interrupted between phases"));
    await expect(runUserMatching("creator", { now })).rejects.toThrow("process interrupted");
    expect(mocks.add).toHaveBeenCalledExactlyOnceWith("match-videos", { userId: "creator" }, {
      delay: 600_000, jobId: `match-followup-creator-${Math.floor(now.getTime() / 600_000)}`,
    });
    expect(mocks.add.mock.invocationCallOrder[0]).toBeLessThan(mocks.apply.mock.invocationCallOrder[0]);
  });

  it("does not detach if the recovery job cannot be persisted", async () => {
    mocks.load.mockResolvedValue({ input: { ...input, posts: [{ id: "a", groupId: "source" }] } });
    mocks.add.mockRejectedValue(new Error("queue unavailable"));
    await expect(runUserMatching("creator", { now })).rejects.toThrow("queue unavailable");
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("queues the same delayed follow-up when capped even without pending hashes", async () => {
    mocks.apply.mockResolvedValue({ ...counters, capped: 1 });
    const result = await runUserMatching("creator", { now, lane: "nightly" });
    expect(result.followUp).toBe(true);
    expect(mocks.add).toHaveBeenCalledExactlyOnceWith("match-videos", { userId: "creator" }, {
      delay: 600_000, jobId: `match-followup-creator-${Math.floor(now.getTime() / 600_000)}`,
    });
  });
});
