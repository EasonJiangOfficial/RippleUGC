/**
 * lib/scheduling/__tests__/swello-consent-charge.test.ts
 *
 * ⛳ THE TRANSPORT DECIDES THE CHARGE — AND IT USED TO BE THE CONSENT.
 *
 * `createScheduledPostRow` defers the creation debit to immutable Swello
 * authorization for a row that took the Swello transport. Before this suite it
 * made that decision from the CONSENT instead: it read
 * `PostTarget.swelloUseAccountDefaults`, skipped `recordScheduledPostsCreated`
 * on the strength of it, and threw if selection then refused.
 *
 * Both halves broke the moment selection learned to refuse an undeliverable
 * transport (`lib/swello/transport-selection.ts`, dispatch off):
 *
 *   • the throw would have failed EVERY consenting creator's scheduling, and
 *   • the charge-skip left a post that is in fact going out on the LEGACY rail
 *     unbilled — the production rows died stranded AND free.
 *
 * So this pins the seam from both sides, driving the REAL selection helper
 * (only `./hooks` is mocked, to observe the charge) against a fake transaction:
 *
 *   dispatch OFF + consent → legacy transport, CHARGED, no throw
 *   dispatch ON  + consent → Swello transport, debit deferred
 *
 * ⚠️ ORDERING IS PART OF THE CONTRACT. Selection now runs BEFORE the charge, in
 * the SAME caller transaction, so a `ScheduleCreditsRefusedError` still unwinds
 * the marker together with the row. That is asserted here, not assumed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleIntent } from "../types";

const hooks = vi.hoisted(() => ({
  assertSchedulingAllowed: vi.fn(async () => {}),
  recordScheduledPostsCreated: vi.fn(async () => {}),
}));
vi.mock("../hooks", () => hooks);

import { createScheduledPostRow } from "../create";

type Row = { publishTransport: string | null };

function fakeTx(consent: boolean, row: Row) {
  const targets = [{ connectedAccountId: "acct-1", swelloUseAccountDefaults: consent }];
  return {
    $queryRaw: vi.fn(async () => []),
    scheduledPost: {
      findUnique: vi.fn(async () => ({
        userId: "user-1",
        premiumRail: true,
        status: "SCHEDULED",
        publishTransport: row.publishTransport,
        publishJobId: null,
        publishHandoff: null,
      })),
      update: vi.fn(async () => {
        row.publishTransport = "SWELLO_PENDING";
        return { count: 1 };
      }),
    },
    postTarget: {
      findFirst: vi.fn(async () => (consent ? { id: "target-1" } : null)),
      findMany: vi.fn(async () => targets),
    },
    swelloAccountMapping: { findFirst: vi.fn(async () => ({ id: "map-1" })) },
  };
}

function intentFor(tx: unknown): ScheduleIntent {
  return {
    origin: "CREATOR_API",
    userId: "user-1",
    campaignId: "camp-1",
    hasVideo: true,
    hasTargets: true,
    willPublish: true,
    premiumRail: true,
    plan: "MAX",
    tx: tx as ScheduleIntent["tx"],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("account-defaults consent with dispatch OFF", () => {
  beforeEach(() => vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false"));

  it("does NOT throw — a consenting creator can still schedule", async () => {
    const row: Row = { publishTransport: null };
    await expect(
      createScheduledPostRow(intentFor(fakeTx(true, row)), async () => ({ id: "post-1" })),
    ).resolves.toEqual({ id: "post-1" });
  });

  it("leaves the row on the legacy transport", async () => {
    const row: Row = { publishTransport: null };
    await createScheduledPostRow(intentFor(fakeTx(true, row)), async () => ({ id: "post-1" }));
    expect(row.publishTransport).toBeNull();
  });

  it("CHARGES it — a legacy row must never publish unbilled", async () => {
    const row: Row = { publishTransport: null };
    const intent = intentFor(fakeTx(true, row));
    await createScheduledPostRow(intent, async () => ({ id: "post-1" }));
    expect(hooks.recordScheduledPostsCreated).toHaveBeenCalledTimes(1);
    expect(hooks.recordScheduledPostsCreated).toHaveBeenCalledWith(intent, ["post-1"]);
  });

  it("propagates a credit refusal, so the caller transaction unwinds the row", async () => {
    const refusal = Object.assign(new Error("no credits"), { name: "ScheduleCreditsRefusedError" });
    hooks.recordScheduledPostsCreated.mockRejectedValueOnce(refusal);
    const row: Row = { publishTransport: null };
    await expect(
      createScheduledPostRow(intentFor(fakeTx(true, row)), async () => ({ id: "post-1" })),
    ).rejects.toBe(refusal);
  });

  it("charges a native (non-consenting) row exactly as before", async () => {
    const row: Row = { publishTransport: null };
    await createScheduledPostRow(intentFor(fakeTx(false, row)), async () => ({ id: "post-1" }));
    expect(hooks.recordScheduledPostsCreated).toHaveBeenCalledTimes(1);
    expect(row.publishTransport).toBeNull();
  });
});

describe("account-defaults consent with dispatch ON", () => {
  beforeEach(() => vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"));

  it("takes the Swello transport and defers the debit to authorization", async () => {
    const row: Row = { publishTransport: null };
    await createScheduledPostRow(intentFor(fakeTx(true, row)), async () => ({ id: "post-1" }));
    expect(row.publishTransport).toBe("SWELLO_PENDING");
    expect(hooks.recordScheduledPostsCreated).not.toHaveBeenCalled();
  });

  it("still charges a mapped row that carries no explicit consent, and still selects it", async () => {
    const row: Row = { publishTransport: null };
    await createScheduledPostRow(intentFor(fakeTx(false, row)), async () => ({ id: "post-1" }));
    expect(row.publishTransport).toBe("SWELLO_PENDING");
    expect(hooks.recordScheduledPostsCreated).toHaveBeenCalledTimes(1);
  });

  it("selects exactly once — the row is read and stamped one time, not twice", async () => {
    const row: Row = { publishTransport: null };
    const tx = fakeTx(true, row);
    await createScheduledPostRow(intentFor(tx), async () => ({ id: "post-1" }));
    expect(tx.scheduledPost.findUnique).toHaveBeenCalledTimes(1);
    expect(tx.scheduledPost.update).toHaveBeenCalledTimes(1);
  });
});

describe("rows the Swello seam must not touch at all", () => {
  beforeEach(() => vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"));

  it.each([
    ["held for approval (willPublish false)", { willPublish: false }],
    ["no video", { hasVideo: false }],
    ["no targets", { hasTargets: false }],
  ])("skips selection entirely for a row that is %s, and charges through the hook", async (_label, over) => {
    const row: Row = { publishTransport: null };
    const tx = fakeTx(true, row);
    await createScheduledPostRow({ ...intentFor(tx), ...over }, async () => ({ id: "post-1" }));
    expect(tx.scheduledPost.findUnique).not.toHaveBeenCalled();
    expect(row.publishTransport).toBeNull();
    expect(hooks.recordScheduledPostsCreated).toHaveBeenCalledTimes(1);
  });

  it("skips selection when the caller supplied no transaction", async () => {
    await createScheduledPostRow(
      { ...intentFor(undefined), tx: null },
      async () => ({ id: "post-1" }),
    );
    expect(hooks.recordScheduledPostsCreated).toHaveBeenCalledTimes(1);
  });
});
