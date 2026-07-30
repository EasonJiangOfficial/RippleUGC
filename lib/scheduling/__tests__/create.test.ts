/**
 * lib/scheduling/__tests__/create.test.ts
 *
 * `createScheduledPostRow` / `createScheduledPostRows` are the row-creation
 * chokepoint all six `ScheduledPost` creators route through. Because this is a
 * pure refactor, the contract that matters is "transparent": the wrapper must
 * be observationally identical to calling the insert directly.
 *
 * What is pinned here:
 *   • the insert thunk runs EXACTLY once (a wrapper that retried would
 *     double-create posts);
 *   • the row is returned unchanged, by identity;
 *   • a rejection propagates unchanged — every migrated caller relies on this
 *     (the ULTRA script drop's compensating delete, the Drive worker's
 *     commit-witness catch, the routes' 500 handlers);
 *   • the hooks are inert and cannot alter the outcome.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createScheduledPostRow, createScheduledPostRows } from "../create";
import type { ScheduleIntent } from "../types";

const INTENT: ScheduleIntent = {
  origin: "CREATOR_API",
  userId: "user-1",
  campaignId: "camp-1",
  hasVideo: true,
  hasTargets: true,
  willPublish: true,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createScheduledPostRow", () => {
  it("invokes the insert exactly once and returns the row by identity", async () => {
    const row = { id: "post-1", description: "hello", targets: [{ id: "t1" }] };
    const insert = vi.fn(async () => row);

    const result = await createScheduledPostRow(INTENT, insert);

    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(); // no arguments injected
    expect(result).toBe(row); // same object, nothing copied or reshaped
  });

  it("does not mutate or filter the returned row (nested includes survive)", async () => {
    const row = {
      id: "post-1",
      campaign: { id: "c1", name: "n" },
      user: { name: "N", email: "e@x.com" },
      targets: [{ id: "t1", status: "SCHEDULED" }],
    };
    const result = await createScheduledPostRow(INTENT, async () => row);
    expect(result).toEqual(row);
    expect(Object.keys(result)).toEqual(["id", "campaign", "user", "targets"]);
  });

  it("propagates an insert rejection unchanged (callers compensate on it)", async () => {
    const boom = Object.assign(new Error("Unique constraint failed"), {
      code: "P2002",
    });
    await expect(
      createScheduledPostRow(INTENT, async () => {
        throw boom;
      }),
    ).rejects.toBe(boom); // identity, so `isSlotConflictError(err)` still works
  });

  it("accepts every origin without changing behaviour", async () => {
    const origins: ScheduleIntent["origin"][] = [
      "CREATOR_API",
      "CREATOR_DRAFT",
      "DRIVE_BATCH_IMPORT",
      "DRIVE_WATCH_WORKER",
      "ULTRA_SCRIPT_DROP",
      "PLANNER_DAILY_ROWS",
    ];
    for (const origin of origins) {
      const insert = vi.fn(async () => ({ id: `post-${origin}` }));
      const result = await createScheduledPostRow({ ...INTENT, origin }, insert);
      expect(insert).toHaveBeenCalledTimes(1);
      expect(result.id).toBe(`post-${origin}`);
    }
  });
});

describe("createScheduledPostRows (createMany batch)", () => {
  it("invokes the insert once and returns the count unchanged", async () => {
    const insert = vi.fn(async () => ({ count: 3 }));
    const result = await createScheduledPostRows(INTENT, insert);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ count: 3 });
  });

  it("propagates a rejection unchanged", async () => {
    const boom = new Error("tx timeout");
    await expect(
      createScheduledPostRows(INTENT, async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
  });

  it("a zero-row batch is still reported faithfully", async () => {
    const result = await createScheduledPostRows(INTENT, async () => ({ count: 0 }));
    expect(result).toEqual({ count: 0 });
  });
});

describe("extension-point hooks are inert in this change", () => {
  it("assertSchedulingAllowed refuses nothing, for any intent", async () => {
    const { assertSchedulingAllowed } = await import("../hooks");
    for (const hasVideo of [true, false]) {
      await expect(
        assertSchedulingAllowed({ ...INTENT, hasVideo }),
      ).resolves.toBeUndefined();
    }
  });

  it("recordScheduledPostsCreated records nothing and resolves", async () => {
    const { recordScheduledPostsCreated } = await import("../hooks");
    await expect(
      recordScheduledPostsCreated(INTENT, ["post-1", "post-2"]),
    ).resolves.toBeUndefined();
    await expect(recordScheduledPostsCreated(INTENT, [])).resolves.toBeUndefined();
  });
});
