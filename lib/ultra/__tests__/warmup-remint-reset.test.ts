/**
 * lib/ultra/__tests__/warmup-remint-reset.test.ts — W2.
 *
 * A re-dispatch/reschedule re-times the PRE/POST VaWarmupTask windows via an
 * upsert whose `update` DELIBERATELY never writes `status` (so a DONE/in-flight
 * warmup is never demoted). But that left a genuinely-broken case: a task the
 * MISSED sweep already advanced (its OLD window elapsed before the VA warmed up)
 * that is now re-timed to a window still in the FUTURE stayed MISSED FOREVER —
 * the sweep only advances PENDING → MISSED and the VA UI hides MISSED, so the
 * re-dispatched slot had no warmup coverage.
 *
 * The fix adds a SEPARATE, MISSED-scoped reset (status = MISSED → PENDING) gated
 * on the NEW window still being ahead of `now`. This suite drives mintWarmupTasks
 * with a spy client + an injected clock and asserts the reset fires for exactly
 * the right (kind, window) pairs — and NEVER touches DONE or PENDING, and NEVER
 * resurrects a genuinely-past re-mint.
 */
import { describe, it, expect, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { mintWarmupTasks } from "@/lib/ultra/dispatch-effects";

const MS_PER_MIN = 60_000;
const PROFILE = { warmupPreMin: 10, warmupPostMin: 5 };

type UpsertArg = {
  where: unknown;
  create: Record<string, unknown>;
  update: Record<string, unknown>;
};
type UpdateManyArg = {
  where: { kind: string } & Record<string, unknown>;
  data: Record<string, unknown>;
};

function spyClient() {
  const upsert = vi.fn(async (_a: UpsertArg) => ({}));
  const updateMany = vi.fn(async (_a: UpdateManyArg) => ({ count: 1 }));
  const client = {
    vaWarmupTask: { upsert, updateMany },
  } as unknown as Prisma.TransactionClient;
  return { client, upsert, updateMany };
}

/** All MISSED-reset updateMany calls keyed by kind. */
function resetsByKind(updateMany: ReturnType<typeof spyClient>["updateMany"]) {
  const byKind: Record<string, UpdateManyArg> = {};
  for (const [arg] of updateMany.mock.calls) {
    byKind[arg.where.kind] = arg;
  }
  return byKind;
}

describe("mintWarmupTasks — MISSED re-dispatch reset (W2)", () => {
  it("re-mint to a FUTURE window resets BOTH PRE and POST via a MISSED-scoped updateMany → PENDING", async () => {
    const { client, upsert, updateMany } = spyClient();
    // slot well ahead of `now` → both windows are in the future.
    const now = new Date("2026-07-08T15:00:00.000Z");
    const slot = new Date("2026-07-08T16:00:00.000Z");

    await mintWarmupTasks("post-1", "va-1", slot, PROFILE, client, now);

    // Windows re-timed by the upsert (2 kinds), reset attempted for BOTH kinds.
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(updateMany).toHaveBeenCalledTimes(2);

    const byKind = resetsByKind(updateMany);
    for (const kind of ["PRE", "POST"] as const) {
      // Reset is scoped to THIS post + kind + status MISSED only → DONE/PENDING
      // rows can never match, so they are never touched by the reset.
      expect(byKind[kind].where).toEqual({
        scheduledPostId: "post-1",
        kind,
        status: "MISSED",
      });
      expect(byKind[kind].data).toEqual({ status: "PENDING" });
    }
  });

  it("the upsert `update` branch NEVER writes status (a DONE warmup is not demoted by a re-time)", async () => {
    const { client, upsert } = spyClient();
    await mintWarmupTasks(
      "post-2",
      "va-2",
      new Date("2026-07-08T16:00:00.000Z"),
      PROFILE,
      client,
      new Date("2026-07-08T15:00:00.000Z"),
    );
    for (const [arg] of upsert.mock.calls) {
      // Status is only ever set on CREATE; the update path re-times windows only.
      expect(arg.update).not.toHaveProperty("status");
      expect(arg.create.status).toBe("PENDING");
    }
  });

  it("a fully PAST re-mint does NOT resurrect a MISSED task (no reset fired)", async () => {
    const { client, updateMany } = spyClient();
    // now is AFTER both windows (slot + postMin < now) → neither window is future.
    const slot = new Date("2026-07-08T16:00:00.000Z");
    const now = new Date(slot.getTime() + 30 * MS_PER_MIN);

    await mintWarmupTasks("post-3", "va-3", slot, PROFILE, client, now);

    // Windows still re-timed (upsert) but the MISSED reset is SKIPPED entirely —
    // a genuinely-past re-mint must never make a missed warmup claimable again.
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("boundary — now BETWEEN slot and slot+postMin: only the still-future POST resets, not the elapsed PRE", async () => {
    const { client, updateMany } = spyClient();
    const slot = new Date("2026-07-08T16:00:00.000Z");
    // PRE ends AT slot (already elapsed: slot <= now), POST ends at slot+5min (future).
    const now = new Date(slot.getTime() + 2 * MS_PER_MIN);

    await mintWarmupTasks("post-4", "va-4", slot, PROFILE, client, now);

    expect(updateMany).toHaveBeenCalledTimes(1);
    const byKind = resetsByKind(updateMany);
    expect(byKind.POST).toBeDefined();
    expect(byKind.PRE).toBeUndefined();
    expect(byKind.POST.where).toEqual({
      scheduledPostId: "post-4",
      kind: "POST",
      status: "MISSED",
    });
  });
});
