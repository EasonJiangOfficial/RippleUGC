import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  link: vi.fn(), hash: vi.fn(), hashMatch: vi.fn(), captionMatch: vi.fn(),
  split: vi.fn(), load: vi.fn(), plan: vi.fn(), apply: vi.fn(), add: vi.fn(),
  defineCommand: vi.fn(), runCommand: vi.fn(), set: vi.fn(), release: vi.fn(), held: new Map<string, string>(),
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
vi.mock("@/lib/queue", () => ({ matchQueue: { add: mocks.add, client: Promise.resolve({ defineCommand: mocks.defineCommand, runCommand: mocks.runCommand }) } }));

import { MatchPlanLockedError, runUserMatching, waitForMatchPlanLock } from "../run-user-matching";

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
  mocks.held.clear();
  mocks.runCommand.mockImplementation(async (name, [key, token]) => {
    if (name === "acquireMatchPlanLock") return mocks.set(key, token);
    if (name === "releaseMatchPlanLock") return mocks.release(key, token);
    throw new Error(`Unknown command ${name}`);
  });
  mocks.set.mockImplementation(async (key, token) => {
    if (mocks.held.has(key)) return null;
    mocks.held.set(key, token);
    return "OK";
  });
  mocks.release.mockImplementation(async (key, token) => {
    if (mocks.held.get(key) !== token) return 0;
    mocks.held.delete(key);
    return 1;
  });
  mocks.link.mockImplementation(async () => { mocks.order.push("link"); return { groupsCreated: 1, linksCreated: 2 }; });
  mocks.hash.mockImplementation(async () => { mocks.order.push("hash"); return { hashed: 3, failed: 4 }; });
  mocks.hashMatch.mockImplementation(async () => { mocks.order.push("hashMatch"); return { groupsCreated: 5, linksCreated: 6, groupsMerged: 7 }; });
  mocks.captionMatch.mockImplementation(async () => { mocks.order.push("captionMatch"); return { groupsCreated: 8, linksCreated: 9 }; });
  mocks.split.mockImplementation(async () => { mocks.order.push("split"); });
  mocks.load.mockImplementation(async () => { mocks.order.push("load"); return { input, rows: new Map() }; });
  mocks.plan.mockImplementation(() => { mocks.order.push("plan"); return plan; });
  mocks.apply.mockImplementation(async () => { mocks.order.push("apply"); return counters; });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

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

  it("runs all pre-steps before acquiring the lock and loading the plan", async () => {
    mocks.set.mockImplementation(async () => { mocks.order.push("acquire"); return "OK"; });
    mocks.release.mockImplementation(async () => { mocks.order.push("release"); return 1; });
    await runUserMatching("creator", { now });
    expect(mocks.order).toEqual(["link", "hash", "split", "acquire", "load", "plan", "apply", "release"]);
  });

  it("retries a held lock every two seconds and throws after sixty seconds", async () => {
    let elapsed = 0;
    const sleep = vi.fn(async (ms: number) => { elapsed += ms; });
    const acquire = vi.fn(async () => elapsed >= 90_000 ? "OK" : null);
    await expect(waitForMatchPlanLock("creator", acquire, { sleep, clock: () => elapsed }))
      .rejects.toBeInstanceOf(MatchPlanLockedError);
    expect(elapsed).toBe(60_000);
    expect(sleep).toHaveBeenCalledTimes(30);
    expect(sleep.mock.calls.every(([ms]) => ms === 2_000)).toBe(true);
    expect(acquire).toHaveBeenCalledTimes(31);
    expect(console.log).toHaveBeenCalledWith("[match-plan] user=creator locked");
  });

  it("acquires on the third retry with an injected sleep and clock", async () => {
    let elapsed = 0;
    const sleep = vi.fn(async (ms: number) => { elapsed += ms; });
    const acquire = vi.fn(async () => elapsed >= 6_000 ? "OK" : null);
    await waitForMatchPlanLock("creator", acquire, { sleep, clock: () => elapsed });
    expect(elapsed).toBe(6_000);
    expect(acquire).toHaveBeenCalledTimes(4);
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it("runs the planner when the lock is acquired on the third retry", async () => {
    vi.useFakeTimers();
    mocks.set.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    const running = runUserMatching("creator", { now });
    await vi.waitFor(() => expect(mocks.set).toHaveBeenCalledTimes(1));
    expect(mocks.load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(6_000);
    await expect(running).resolves.toEqual({ mode: "planner", counters, followUp: false });
    expect(mocks.set).toHaveBeenCalledTimes(4);
    expect(mocks.apply).toHaveBeenCalledTimes(1);
  });

  it("returns the result even when releasing the lock rejects", async () => {
    const error = new Error("redis unavailable");
    mocks.release.mockRejectedValue(error);
    await expect(runUserMatching("creator", { now })).resolves.toEqual({ mode: "planner", counters, followUp: false });
    expect(console.error).toHaveBeenCalledWith("[match-plan] user=creator Lock release error:", error);
  });

  it("followUp enqueues a delayed job with the ten-minute user bucket", async () => {
    mocks.plan.mockReturnValue({ ...plan, followUp: true });
    const result = await runUserMatching("creator", { now });
    expect(result.followUp).toBe(true);
    expect(mocks.add).toHaveBeenCalledExactlyOnceWith("match-videos", { userId: "creator", followUpAttempt: 1 }, {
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
    expect(mocks.add).toHaveBeenCalledExactlyOnceWith("match-videos", { userId: "creator", followUpAttempt: 1 }, {
      delay: 600_000, jobId: `match-followup-creator-${Math.floor(now.getTime() / 600_000)}`,
    });
  });

  it("persists recovery before a writer death between detach and attach", async () => {
    mocks.load.mockResolvedValue({ input: { ...input, posts: [{ id: "a", groupId: "source" }] } });
    mocks.apply.mockRejectedValue(new Error("process interrupted between phases"));
    await expect(runUserMatching("creator", { now })).rejects.toThrow("process interrupted");
    expect(mocks.add).toHaveBeenCalledExactlyOnceWith("match-videos", { userId: "creator", followUpAttempt: 1 }, {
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

  it("serializes concurrent job and nightly applies until compensation and sweep finish", async () => {
    vi.useFakeTimers();
    let entered!: () => void, finish!: () => void;
    const applying = new Promise<void>(resolve => { entered = resolve; });
    const pending = new Promise<void>(resolve => { finish = resolve; });
    mocks.apply.mockImplementationOnce(async () => { entered(); await pending; return counters; });
    const first = runUserMatching("creator", { now, lane: "job" });
    await applying;
    try {
      const second = runUserMatching("creator", { now, lane: "nightly" });
      const rejected = expect(second).rejects.toBeInstanceOf(MatchPlanLockedError);
      await vi.waitFor(() => expect(mocks.set).toHaveBeenCalledTimes(2));
      await vi.advanceTimersByTimeAsync(60_000);
      await rejected;
      expect(mocks.apply).toHaveBeenCalledTimes(1);
      expect(console.log).toHaveBeenCalledWith("[match-plan] user=creator locked");
      expect(mocks.add).not.toHaveBeenCalled();
      expect(mocks.release).not.toHaveBeenCalled();
      expect(mocks.set).toHaveBeenCalledWith("match-plan-lock:creator", expect.any(String));
      expect(mocks.set.mock.calls[0][1]).not.toBe(mocks.set.mock.calls[1][1]);
      expect(mocks.defineCommand).toHaveBeenCalledWith("acquireMatchPlanLock", {
        numberOfKeys: 1, lua: 'return redis.call("set", KEYS[1], ARGV[1], "NX", "PX", 600000)',
      });
      expect(mocks.defineCommand).toHaveBeenCalledWith("releaseMatchPlanLock", {
        numberOfKeys: 1, lua: 'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
      });
    } finally { finish(); await first; }
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith("match-plan-lock:creator", mocks.set.mock.calls[0][1]);
    expect(mocks.held.size).toBe(0);
  });

  it.each(["recovery", "stale"])("stops the %s-only chain after three follow-ups", async (reason) => {
    if (reason === "recovery") mocks.load.mockResolvedValue({ input: { ...input, posts: [{ id: "a", groupId: "source" }] } });
    mocks.apply.mockResolvedValue({ ...counters, skippedStale: reason === "stale" ? 1 : 0 });
    let followUpAttempt = 0;
    for (let attempt = 0; attempt <= 3; attempt++) {
      mocks.add.mockClear();
      const result = await runUserMatching("creator", { now: new Date(now.getTime() + attempt * 600_000), followUpAttempt });
      expect(result.followUp).toBe(attempt < 3);
      if (attempt < 3) {
        expect(mocks.add).toHaveBeenCalledTimes(1);
        followUpAttempt = mocks.add.mock.calls[0][1].followUpAttempt;
        expect(followUpAttempt).toBe(attempt + 1);
      } else expect(mocks.add).not.toHaveBeenCalled();
    }
  });

  it.each(["hash", "cap"])("keeps %s follow-ups beyond the recovery limit", async (reason) => {
    if (reason === "hash") mocks.plan.mockReturnValue({ ...plan, followUp: true });
    if (reason === "cap") mocks.apply.mockResolvedValue({ ...counters, capped: 1 });
    expect((await runUserMatching("creator", { now, followUpAttempt: 3 })).followUp).toBe(true);
    expect(mocks.add.mock.calls[0][1]).toEqual({ userId: "creator", followUpAttempt: 4 });
  });

  it("releases the lock on writer failure without deleting a successor's lock", async () => {
    mocks.apply.mockImplementation(async () => {
      mocks.held.set("match-plan-lock:creator", "successor");
      throw new Error("writer failed");
    });
    await expect(runUserMatching("creator", { now })).rejects.toThrow("writer failed");
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.held.get("match-plan-lock:creator")).toBe("successor");
  });

  it("queues the same delayed follow-up when capped even without pending hashes", async () => {
    mocks.apply.mockResolvedValue({ ...counters, capped: 1 });
    const result = await runUserMatching("creator", { now, lane: "nightly" });
    expect(result.followUp).toBe(true);
    expect(mocks.add).toHaveBeenCalledExactlyOnceWith("match-videos", { userId: "creator", followUpAttempt: 1 }, {
      delay: 600_000, jobId: `match-followup-creator-${Math.floor(now.getTime() / 600_000)}`,
    });
  });
});
