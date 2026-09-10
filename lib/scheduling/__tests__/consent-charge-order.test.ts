/**
 * lib/scheduling/__tests__/consent-charge-order.test.ts
 *
 * ═══ THE MONEY HALF OF "CONSENT IS NOT OWNERSHIP" ═════════════════════════
 * `createScheduledPostRow` used to branch on the row's targets: if ANY carried
 * `swelloUseAccountDefaults`, it SKIPPED `recordScheduledPostsCreated` outright
 * and demanded that selection stamp a transport, throwing when it could not.
 * The premise was that Swello authorization would bill the post instead.
 *
 * With dispatch off nothing authorized it, so the post was never charged — and
 * (being stamped `SWELLO_PENDING`) never published either. The creator got a
 * dead post for free; Ripple delivered nothing and billed nothing.
 *
 * Two things are pinned here, and they are the same decision seen from both
 * ends:
 *   1. EVERY chargeable row is charged at creation, consent or not. A row that
 *      Swello later takes is reconciled against the SAME idempotency key by
 *      `authorizeSwelloSchedule`, so charging first cannot double-bill.
 *   2. THE CHARGE RUNS BEFORE SELECTION. `lib/credits/debit.ts` fails CLOSED on
 *      a post that already carries a transport (`TRANSPORT_OWNED`), so stamping
 *      first throws inside the creation transaction and rolls the whole post
 *      back — the trap the previous attempt at this fix fell into.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const calls: string[] = [];
const charge = vi.hoisted(() => vi.fn());
const select = vi.hoisted(() => vi.fn());
const allowed = vi.hoisted(() => vi.fn());
vi.mock("../hooks", () => ({
  assertSchedulingAllowed: allowed,
  recordScheduledPostsCreated: charge,
}));
vi.mock("@/lib/swello/transport-selection", () => ({
  selectSwelloTransportInTx: select,
  SWELLO_PENDING_TRANSPORT: "SWELLO_PENDING",
}));

import { createScheduledPostRow } from "../create";
import type { ScheduleIntent } from "../types";

const tx = { postTarget: { findFirst: vi.fn(async () => ({ id: "t1" })) } };
const INTENT = {
  origin: "DRIVE_WATCH_WORKER",
  userId: "user-1",
  campaignId: "camp-1",
  hasVideo: true,
  hasTargets: true,
  willPublish: true,
  premiumRail: true,
  plan: "MAX",
  tx,
} as unknown as ScheduleIntent;

beforeEach(() => {
  calls.length = 0;
  vi.clearAllMocks();
  allowed.mockResolvedValue(undefined);
  charge.mockImplementation(async () => { calls.push("charge"); });
  select.mockImplementation(async () => { calls.push("select"); return false; });
});

describe("a consenting row is charged like the legacy row it still is", () => {
  it("charges at creation even when every target consents to Swello defaults", async () => {
    const row = await createScheduledPostRow(INTENT, async () => ({ id: "post-1" }));

    expect(row).toEqual({ id: "post-1" });
    expect(charge).toHaveBeenCalledOnce();
    expect(charge).toHaveBeenCalledWith(INTENT, ["post-1"]);
  });

  it("charges BEFORE selection, so the debit never meets a stamped transport", async () => {
    select.mockImplementation(async () => { calls.push("select"); return true; });

    await createScheduledPostRow(INTENT, async () => ({ id: "post-1" }));

    expect(calls).toEqual(["charge", "select"]);
  });

  it("does not fail creation when Swello declines the post", async () => {
    select.mockResolvedValue(false);

    await expect(createScheduledPostRow(INTENT, async () => ({ id: "post-1" }))).resolves.toEqual({ id: "post-1" });
    expect(charge).toHaveBeenCalledOnce();
  });

  it("never asks the targets about consent to decide the charge", async () => {
    await createScheduledPostRow(INTENT, async () => ({ id: "post-1" }));

    expect(tx.postTarget.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    ["held for approval", { willPublish: false }],
    ["no targets", { hasTargets: false }],
    ["no video", { hasVideo: false }],
  ])("still charges but selects nothing for a row that is %s", async (_label, over) => {
    await createScheduledPostRow({ ...INTENT, ...over } as ScheduleIntent, async () => ({ id: "post-1" }));

    expect(charge).toHaveBeenCalledOnce();
    expect(select).not.toHaveBeenCalled();
  });
});
