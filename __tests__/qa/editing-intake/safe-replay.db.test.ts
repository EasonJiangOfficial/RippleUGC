import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { acquireTrialSubsidyLock } from "@/lib/editor/trial-subsidy";

const session = vi.hoisted(() => vi.fn());
const storage = vi.hoisted(() => ({
  headObject: vi.fn(async () => ({ contentType: "video/mp4", contentLength: 4096 })),
  deleteStorageObjects: vi.fn(async (paths: string[]) => ({ deleted: paths.length, errors: [] })),
}));
vi.mock("@/lib/editor/creator-session", () => ({ requireCreatorWithPlan: session }));
vi.mock("@/lib/storage", () => storage);
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/notification-service", () => ({ createNotification: async () => ({ ok: true }) }));
// Every edit is over the month's included edits, so each one is paid. A limit
// of 0 now pauses editing (ruling: "null = unlimited, 0 = editing paused").
vi.mock("@/lib/editor/monthly-edit-budget", () => ({ remainingMonthlyEdits: async () => 0 }));
import { POST } from "@/app/api/editing/requests/route";
import { discardIngredientObjects } from "@/lib/editor/ingredient-storage";

const db = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (!["localhost", "127.0.0.1"].includes(db.hostname) || !db.pathname.endsWith("_qa_waveoneverify")) throw Error("Requires the sealed disposable waveoneverify database");
const users: string[] = [];
async function fixture(credits = 4) {
  const id = `qa-replay-${randomUUID()}`; users.push(id);
  await prisma.user.create({ data: { id, email: `${id}@qa.ripple.local`, role: "CREATOR", plan: "MAX", emailVerified: true, onboardingCompleted: true } });
  await prisma.creditAccount.create({ data: { userId: id, balanceCredits: credits } });
  session.mockResolvedValue({ userId: id, plan: "MAX", creditMetered: true, error: null });
  return { id, body: { clientKey: randomUUID(), autoEdit: true, referenceVideoId: "qa-reference", storagePaths: [`edit-requests/${id}/asset/clip.mp4`] } };
}
function submit(body: object) {
  return POST(new NextRequest("http://localhost:3158/api/editing/requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
}
beforeEach(() => { storage.headObject.mockClear(); storage.deleteStorageObjects.mockClear(); });
// Owner, 2026-10-23: Pro and Max include monthly edits. Every scenario here is
// about a PAID four-credit receipt, so this lane's limits are 0 (every video
// debits) while the file runs, and are put back after.
let savedEditLimits: { proMonthlyEditLimit: number | null; maxMonthlyEditLimit: number | null } | null = null;
beforeAll(async () => {
  savedEditLimits = await prisma.siteSettings.findUnique({ where: { id: "default" }, select: { proMonthlyEditLimit: true, maxMonthlyEditLimit: true } });
  await prisma.siteSettings.upsert({ where: { id: "default" }, create: { id: "default", proMonthlyEditLimit: 0, maxMonthlyEditLimit: 0 }, update: { proMonthlyEditLimit: 0, maxMonthlyEditLimit: 0 } });
});
afterAll(async () => {
  if (savedEditLimits) await prisma.siteSettings.update({ where: { id: "default" }, data: savedEditLimits });
  await prisma.editRequestAsset.deleteMany({ where: { request: { creatorUserId: { in: users } } } });
  await prisma.editRequest.deleteMany({ where: { creatorUserId: { in: users } } });
  await prisma.creditLedgerEntry.deleteMany({ where: { userId: { in: users } } });
  await prisma.creditAccount.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});
it("recovers the actual committed final-credit request without another debit or source deletion", async () => {
  const { id, body } = await fixture();
  const first = await submit(body); expect(first.status).toBe(200);
  const receipt = await first.json();
  expect(Number((await prisma.creditAccount.findUniqueOrThrow({ where: { userId: id } })).balanceCredits)).toBe(0);
  const retry = await submit(body); expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({ editRequestId: receipt.editRequestId, duplicate: true });
  expect(await prisma.creditLedgerEntry.count({ where: { userId: id, type: "DEBIT" } })).toBe(1);
  expect(storage.deleteStorageObjects).not.toHaveBeenCalled();
  expect(await prisma.editRequestAsset.count({ where: { editRequestId: receipt.editRequestId } })).toBe(1);
});
it("recovers the fifth trial request after the subsidy cap is exhausted", async () => {
  const { id, body } = await fixture(30);
  const acceptedAt = new Date(Date.now() - 60_000);
  await prisma.user.update({ where: { id }, data: { creatorTrialAcceptedAt: acceptedAt, trialEndsAt: new Date(Date.now() + 6 * 86400000) } });
  await prisma.editRequest.createMany({ data: Array.from({ length: 4 }, (_, i) => ({ id: `${id}-${i}`, creatorUserId: id, referenceVideoId: "qa-ref", trialSubsidised: true, claimDeadlineAt: new Date(Date.now() + 86400000) })) });
  const first = await submit(body); expect(first.status).toBe(200);
  const retry = await submit(body); expect(retry.status).toBe(200);
  expect((await retry.json()).duplicate).toBe(true);
  expect(await prisma.editRequest.count({ where: { creatorUserId: id, trialSubsidised: true } })).toBe(5);
  expect(storage.deleteStorageObjects).not.toHaveBeenCalled();
});
it("rejects another target for the same key without deleting original files", async () => {
  const { body } = await fixture(); expect((await submit(body)).status).toBe(200);
  const changed = await submit({ ...body, referenceVideoId: "another-reference" });
  expect(changed.status).toBe(409); expect((await changed.json()).reason).toBe("REQUEST_IDENTITY_CONFLICT");
  expect(storage.deleteStorageObjects).not.toHaveBeenCalled();
});
it("still gates extra clips and deletes only the new refused upload", async () => {
  const { id, body } = await fixture(); expect((await submit(body)).status).toBe(200);
  const extra = `edit-requests/${id}/extra/clip.mp4`;
  const denied = await submit({ ...body, storagePaths: [...body.storagePaths, extra] });
  expect(denied.status).toBe(402);
  expect(storage.deleteStorageObjects).toHaveBeenCalledExactlyOnceWith([extra], expect.any(AbortSignal));
});
it("preserves eligible append retries without duplicate assets or charges", async () => {
  const { id, body } = await fixture(12); const first = await submit(body); expect(first.status).toBe(200);
  const receipt = await first.json();
  const extra = { ...body, storagePaths: [...body.storagePaths, `edit-requests/${id}/extra/clip.mp4`] };
  const results = await Promise.all([submit(extra), submit(extra)]);
  expect(results.map(r => r.status)).toEqual([200, 200]);
  expect(await prisma.editRequestAsset.count({ where: { editRequestId: receipt.editRequestId } })).toBe(2);
  expect(await prisma.creditLedgerEntry.count({ where: { userId: id, type: "DEBIT" } })).toBe(1);
});
it("does not disclose or delete another creator's keyed request", async () => {
  const original = await fixture(); const first = await submit(original.body); const receipt = await first.json();
  await fixture(0);
  const other = await submit(original.body); expect(other.status).not.toBe(200);
  expect(JSON.stringify(await other.json())).not.toContain(receipt.editRequestId);
  expect(storage.deleteStorageObjects).not.toHaveBeenCalled();
});
it("waits for a concurrent creation lock then preserves the newly committed source", async () => {
  const { id, body } = await fixture();
  let locked!: () => void; const hasLock = new Promise<void>(resolve => { locked = resolve; });
  let release!: () => void; const finish = new Promise<void>(resolve => { release = resolve; });
  const creating = prisma.$transaction(async tx => {
    await acquireTrialSubsidyLock(tx, id); locked(); await finish;
    const request = await tx.editRequest.create({ data: { creatorUserId: id, referenceVideoId: "ref", claimDeadlineAt: new Date(Date.now() + 86400000) } });
    await tx.editRequestAsset.create({ data: { editRequestId: request.id, storagePath: body.storagePaths[0], filename: "clip.mp4", contentType: "video/mp4", kind: "VIDEO", sizeBytes: 4096 } });
  });
  await hasLock;
  const cleanup = discardIngredientObjects(body.storagePaths, "QA concurrent refusal", id);
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(storage.deleteStorageObjects).not.toHaveBeenCalled();
  release(); await creating; expect(await cleanup).toEqual({ deleted: 0 });
  expect(storage.deleteStorageObjects).not.toHaveBeenCalled();
});
it("an unknown locked HEAD failure spends nothing, keeps uploads, and allows the same-key retry", async () => {
  const { id, body } = await fixture();
  storage.headObject.mockResolvedValueOnce({ contentType: "video/mp4", contentLength: 4096 })
    .mockRejectedValueOnce(new Error("Controlled HEAD timeout"));
  expect((await submit(body)).status).toBe(500);
  expect(await prisma.creditLedgerEntry.count({ where: { userId: id, type: "DEBIT" } })).toBe(0);
  expect(await prisma.editRequest.count({ where: { creatorUserId: id } })).toBe(0);
  expect(storage.deleteStorageObjects).not.toHaveBeenCalled();
  expect((await submit(body)).status).toBe(200);
  expect(await prisma.creditLedgerEntry.count({ where: { userId: id, type: "DEBIT" } })).toBe(1);
});
it("a finished keyed request is not reported as a new successful submission", async () => {
  const { body } = await fixture(); const first = await submit(body); const receipt = await first.json();
  await prisma.editRequest.update({ where: { id: receipt.editRequestId }, data: { status: "CANCELLED" } });
  const retry = await submit(body);
  expect(retry.status).toBe(409); expect((await retry.json()).reason).toBe("REQUEST_ALREADY_FINISHED");
  expect(storage.deleteStorageObjects).not.toHaveBeenCalled();
});
it("Lite can recover its existing receipt but cannot append new editing material", async () => {
  const { id, body } = await fixture(12); expect((await submit(body)).status).toBe(200);
  await prisma.user.update({ where: { id }, data: { plan: "LITE" } });
  session.mockResolvedValue({ userId: id, plan: "LITE", creditMetered: false, error: null });
  expect((await submit(body)).status).toBe(200);
  const extra = `edit-requests/${id}/lite-extra/clip.mp4`;
  expect((await submit({ ...body, storagePaths: [...body.storagePaths, extra] })).status).toBe(403);
  expect(storage.deleteStorageObjects).toHaveBeenCalledExactlyOnceWith([extra], expect.any(AbortSignal));
  expect(await prisma.creditLedgerEntry.count({ where: { userId: id, type: "DEBIT" } })).toBe(1);
});
