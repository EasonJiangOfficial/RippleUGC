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
 *   • the hooks cannot alter the outcome for a row that costs nothing.
 *
 * ⚠️ THE FIXTURE IS DELIBERATELY A NON-METERED CREATOR. The post-insert hook is
 * no longer inert — it posts the 1-credit POST charge (lib/scheduling/hooks.ts)
 * — so a metered intent here would need a seeded balance and would make this
 * suite about billing instead of about the wrapper's transparency. Owner spec
 * Q8's LITE exemption gives a clean, real, zero-I/O fixture for that. The
 * charge itself is covered by `./credit-charge.test.ts` and its call-site sweep.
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
  // LITE is outside the credit system (owner spec Q8), so the charge hook
  // returns before any balance read, any account read, and any I/O at all.
  plan: "LITE",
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

describe("extension-point hooks", () => {
  it("assertSchedulingAllowed is STILL inert — it performs no I/O, for any intent", async () => {
    // Load-bearing: two callers run it inside a transaction, one under an
    // advisory lock with a 10s timeout. Slow I/O here would blow that timeout
    // and serialise every creator on the campaign. The credit charge lives in
    // the POST-insert hook precisely so this one can stay free.
    const { assertSchedulingAllowed } = await import("../hooks");
    for (const hasVideo of [true, false]) {
      await expect(
        assertSchedulingAllowed({ ...INTENT, hasVideo }),
      ).resolves.toBeUndefined();
    }
  });

  it("recordScheduledPostsCreated is a no-op for a non-metered creator", async () => {
    const { recordScheduledPostsCreated } = await import("../hooks");
    await expect(
      recordScheduledPostsCreated(INTENT, ["post-1", "post-2"]),
    ).resolves.toBeUndefined();
    await expect(recordScheduledPostsCreated(INTENT, [])).resolves.toBeUndefined();
  });

  it("an empty id list never charges, whatever the plan", async () => {
    // `createScheduledPostRows` (the planner's `createMany`) passes an EMPTY
    // list because `createMany` returns only a count. That must read as
    // "nothing to charge", never as a charge with a missing reference.
    const { recordScheduledPostsCreated } = await import("../hooks");
    await expect(
      recordScheduledPostsCreated({ ...INTENT, plan: "MAX" }, []),
    ).resolves.toBeUndefined();
  });
});
