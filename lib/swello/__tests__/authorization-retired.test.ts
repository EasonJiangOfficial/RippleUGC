/**
 * Boosted posting has ended (owner 2026-10-21: "disable the credits system
 * except for editing"). The Swello schedule authorization held the last
 * PREMIUM_POST debit; it now refuses before any read, write or debit, even with
 * every SWELLO_* switch on, so turning dispatch back on cannot charge anyone.
 *
 * SPEC CHANGE: the authorization-billing / -facebook-follow / -platforms /
 * -revision suites pinned that debit and were removed with it.
 */
import { expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({ debit: vi.fn(), db: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: () => { f.db(); throw new Error("no database read or write expected"); } }) }));
vi.mock("@/lib/credits/debit", () => ({ debitCreditsInTx: (...args: unknown[]) => f.debit(...args), isCreditExempt: async () => false }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: async () => "https://example.invalid/video.mp4" }));
// Dispatch switched ON, as if SWELLO_SCHEDULE_DISPATCH_ENABLED were "true".
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: () => ({ apiKey: "synthetic" }) }));

import { authorizeSwelloSchedule, SwelloAuthorizationRefusal } from "../authorization";

it("refuses DISABLED with dispatch on, and never reads, writes or debits", async () => {
  const run = authorizeSwelloSchedule({ userId: "user", scheduledPostId: "post", revision: 1, transport: "SWELLO" });
  await expect(run).rejects.toBeInstanceOf(SwelloAuthorizationRefusal);
  await expect(authorizeSwelloSchedule({ userId: "user", scheduledPostId: "post", revision: 1, transport: "SWELLO" })).rejects.toMatchObject({ reason: "DISABLED" });
  expect(f.debit).not.toHaveBeenCalled();
  expect(f.db).not.toHaveBeenCalled();
});
