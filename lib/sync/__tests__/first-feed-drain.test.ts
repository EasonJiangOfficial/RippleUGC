/**
 * The one first-drain claim shared by the PFM reconcile and the first read
 * after an attach: SET NX for 30 minutes, fail closed, released on demand.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const redis = vi.hoisted(() => ({ keys: new Map<string, string>(), down: false, set: vi.fn(), del: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  sharedRedis: () => ({
    set: async (...a: unknown[]) => {
      redis.set(...a);
      if (redis.down) throw new Error("Connection is closed.");
      const [key, value, , , nx] = a as [string, string, string, number, string];
      if (nx === "NX" && redis.keys.has(key)) return null;
      redis.keys.set(key, value);
      return "OK";
    },
    del: async (key: string) => {
      redis.del(key);
      if (redis.down) throw new Error("Connection is closed.");
      redis.keys.delete(key);
      return 1;
    },
  }),
}));

import { claimFirstFeedDrain, releaseFirstFeedDrain } from "@/lib/sync/first-feed-drain";

beforeEach(() => {
  redis.keys.clear();
  redis.down = false;
  redis.set.mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("first feed drain claim", () => {
  it("whichever claims second skips; per account", async () => {
    expect(await claimFirstFeedDrain("a1")).toBe(true);
    expect(await claimFirstFeedDrain("a1")).toBe(false);
    expect(await claimFirstFeedDrain("a2")).toBe(true);
    expect(redis.set).toHaveBeenCalledWith("first-feed-drain:a1", "1", "EX", 1800, "NX");
  });

  it("a release lets the next drain claim", async () => {
    await claimFirstFeedDrain("a1");
    await releaseFirstFeedDrain("a1");
    expect(await claimFirstFeedDrain("a1")).toBe(true);
  });

  it("fails closed: no Redis, no claim; a release never throws", async () => {
    redis.down = true;
    expect(await claimFirstFeedDrain("a1")).toBe(false);
    await expect(releaseFirstFeedDrain("a1")).resolves.toBeUndefined();
  });
});
