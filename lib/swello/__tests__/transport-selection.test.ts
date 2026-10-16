import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { selectSwelloTransportInTx } from "../transport-selection";

const post = { userId: "u1", premiumRail: true, status: "SCHEDULED", publishTransport: null, publishJobId: null, publishHandoff: null };
const db = {
  $queryRaw: vi.fn(),
  scheduledPost: { findUnique: vi.fn(), update: vi.fn() },
  postTarget: { findMany: vi.fn() },
  swelloAccountMapping: { findFirst: vi.fn() },
};
const select = () => selectSwelloTransportInTx(db as unknown as Prisma.TransactionClient, { scheduledPostId: "p1", userId: "u1" });
beforeEach(() => {
  vi.resetAllMocks();
  db.scheduledPost.findUnique.mockResolvedValue(post);
  db.postTarget.findMany.mockResolvedValue([{ connectedAccountId: "a1", swelloUseAccountDefaults: null, igFacebookCrosspost: null }]);
  db.swelloAccountMapping.findFirst.mockResolvedValue(null);
});
afterEach(() => vi.unstubAllEnvs());
it.each(["true", "false"])("owns an unmapped Boosted post with dispatch=%s before authorization", async enabled => {
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", enabled);
  expect(await select()).toBe(true);
  expect(db.scheduledPost.update).toHaveBeenCalledWith({ where: { id: "p1", publishTransport: null }, data: { publishTransport: "SWELLO_PENDING" } });
});
it.each([
  { premiumRail: false }, { status: "DRAFT" }, { status: "FAILED" },
  { publishHandoff: "SHEET_PENDING" }, { publishHandoff: "SHEET_WRITTEN" },
  { publishJobId: "existing-job" }, { userId: "other" }, { publishTransport: "UNKNOWN" },
])("does not steal existing ownership or native/draft posts: %j", async overrides => {
  db.scheduledPost.findUnique.mockResolvedValue({ ...post, ...overrides });
  expect(await select()).toBe(false);
  expect(db.scheduledPost.update).not.toHaveBeenCalled();
});
it.each(["SWELLO", "SWELLO_PENDING"])("retains %s idempotently", async publishTransport => {
  db.scheduledPost.findUnique.mockResolvedValue({ ...post, publishTransport });
  expect(await select()).toBe(true);
  expect(db.scheduledPost.update).not.toHaveBeenCalled();
});
// Owner, 2026-10-16: "Even without approval, it should still schedule it with
// Swello". A held Boosted post is selected at save, never at approval.
it("selects a held (PENDING_APPROVAL) Boosted post so it is scheduled with Swello at once", async () => {
  db.scheduledPost.findUnique.mockResolvedValue({ ...post, status: "PENDING_APPROVAL" });
  expect(await select()).toBe(true);
  expect(db.scheduledPost.update).toHaveBeenCalledWith({ where: { id: "p1", publishTransport: null }, data: { publishTransport: "SWELLO_PENDING" } });
});
it("still refuses a held post that is not on the Boosted rail", async () => {
  db.scheduledPost.findUnique.mockResolvedValue({ ...post, status: "PENDING_APPROVAL", premiumRail: false });
  expect(await select()).toBe(false);
});
