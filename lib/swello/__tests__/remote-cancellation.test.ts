import { afterEach, describe, expect, it, vi } from "vitest";
const transaction = vi.hoisted(() => vi.fn());
const swelloSwitch = vi.hoisted(() => ({ enabled: false }));
// ⛳ MOVED TO THE NEW RULING (2026-09-11): the gate is the ONE admin kill switch
// `SiteSettings.swelloEnabled`, not `SWELLO_SCHEDULE_DISPATCH_ENABLED`. Both
// "default off" cases below are unchanged in what they assert.
vi.mock("@/lib/site-settings", () => ({ getSwelloEnabled: vi.fn(async () => swelloSwitch.enabled) }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: transaction } }));
import { cancelRemoteSwelloPost } from "../remote-cancellation";
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
it("default-off cancellation has no database or HTTP effects", async () => {
  swelloSwitch.enabled = false;
  const fetcher = vi.fn();
  expect(await cancelRemoteSwelloPost({ userId: "fixture", scheduledPostId: "fixture" }, { fetch: fetcher })).toEqual({ status: "DISABLED", results: [] });
  expect(transaction).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
});

/**
 * The PATCH/replacement protocol's default-off boundary. ⛔ Rollout stays off:
 * with no dispatch config there must be NO database transaction and NO HTTP for
 * any of the three entry points — a mutation, its confirmation, or a
 * replacement authorization.
 */
it("default-off mutation has no database or HTTP effects", async () => {
  swelloSwitch.enabled = false;
  const { applySwelloPostMutation, authorizeSwelloPostReplacement } = await import("../remote-cancellation");
  const fetcher = vi.fn();
  expect(await applySwelloPostMutation({ userId: "fixture", scheduledPostId: "fixture", next: { description: "fixed" } }, { fetch: fetcher }))
    .toEqual({ status: "DISABLED", revision: null, results: [] });
  expect(await authorizeSwelloPostReplacement({ userId: "fixture", scheduledPostId: "fixture" }, { fetch: fetcher }))
    .toEqual({ status: "DISABLED" });
  expect(transaction).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});

it("default-off mutation stays off even with a key present", async () => {
  // The key alone is not authorization: swelloScheduleDispatchConfig() requires
  // the admin kill switch as well (lib/swello/config.ts).
  vi.stubEnv("SWELLO_API_KEY", "sw_live_fixture");
  const { applySwelloPostMutation } = await import("../remote-cancellation");
  const fetcher = vi.fn();
  expect((await applySwelloPostMutation({ userId: "fixture", scheduledPostId: "fixture", next: { scheduledAt: "2026-09-12T10:00:00.000Z" } }, { fetch: fetcher })).status).toBe("DISABLED");
  expect(transaction).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});

/**
 * The fence between the two protocols. An unresolved mutation still blocks
 * cancellation exactly as before; a mutation that reached a verdict no longer
 * blocks it forever — before the PATCH protocol existed, one caption fix would
 * have frozen the post's cancellation and therefore its refund.
 */
describe("a pending mutation blocks cancellation; a finished one does not", () => {
  const schedule = { action: "SCHEDULE", state: "RECEIPT_CONFIRMED" };
  it.each(["INTENT", "PATCH_ATTEMPTING", "PATCH_OBSERVED", "PATCH_UNKNOWN"])(
    "blocks cancellation while a PATCH is %s", async state => {
      const { pendingSwelloMutationBlocks } = await import("../remote-cancellation");
      expect(pendingSwelloMutationBlocks([schedule, { action: "PATCH", state }])).toBe(true);
      // ...but the mutation protocol may still re-scope its OWN operation.
      expect(pendingSwelloMutationBlocks([schedule, { action: "PATCH", state }], true)).toBe(false);
    });
  it.each(["RECEIPT_CONFIRMED", "REFUSED"])("releases cancellation once the PATCH is %s", async state => {
    const { pendingSwelloMutationBlocks } = await import("../remote-cancellation");
    expect(pendingSwelloMutationBlocks([schedule, { action: "PATCH", state }])).toBe(false);
  });
  it("never lets an unknown action through, with or without the mutation flag", async () => {
    const { pendingSwelloMutationBlocks } = await import("../remote-cancellation");
    for (const allow of [false, true]) {
      expect(pendingSwelloMutationBlocks([schedule, { action: "FUTURE_ACTION", state: "RECEIPT_CONFIRMED" }], allow)).toBe(true);
    }
  });
  it("is satisfied by a plain schedule-and-cancel group", async () => {
    const { pendingSwelloMutationBlocks } = await import("../remote-cancellation");
    expect(pendingSwelloMutationBlocks([schedule, { action: "CANCEL", state: "CANCEL_CONFIRMED" }])).toBe(false);
  });
});
