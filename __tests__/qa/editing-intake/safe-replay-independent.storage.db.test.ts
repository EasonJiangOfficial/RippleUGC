import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { acquireTrialSubsidyLock } from "@/lib/editor/trial-subsidy";

const session = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/creator-session", () => ({ requireCreatorWithPlan: session }));

vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/notification-service", () => ({ createNotification: async () => ({ ok: true }) }));
// Every edit is over the month's included edits, so each one is paid. A limit
// of 0 now pauses editing (ruling: "null = unlimited, 0 = editing paused").
vi.mock("@/lib/editor/monthly-edit-budget", () => ({ remainingMonthlyEdits: async () => 0 }));
import { POST } from "@/app/api/editing/requests/route";
import { uploadBuffer, headObject, deleteStorageObjects } from "@/lib/storage";

const db = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (!["localhost", "127.0.0.1"].includes(db.hostname) || !db.pathname.endsWith("_qa_waveoneverify")) throw Error("Requires the sealed disposable waveoneverify database");
const users: string[] = [];
const paths: string[] = [];
if (process.env.S3_BUCKET_NAME !== "ripple-qa" || new URL(process.env.S3_ENDPOINT!).hostname !== "localhost") throw Error("Only local QA storage allowed");
async function fixture(credits = 4) {
  const id = `qa-independent-storage-${randomUUID()}`; users.push(id);
  await prisma.user.create({ data: { id, email: `${id}@qa.ripple.local`, role: "CREATOR", plan: "MAX", emailVerified: true, onboardingCompleted: true } });
  await prisma.creditAccount.create({ data: { userId: id, balanceCredits: credits } });
  session.mockResolvedValue({ userId: id, plan: "MAX", creditMetered: true, error: null });
  const path = `edit-requests/${id}/asset/clip.mp4`; paths.push(path);
  await uploadBuffer(path, Buffer.alloc(4096, 1), "video/mp4");
  return { id, body: { clientKey: randomUUID(), autoEdit: true, referenceVideoId: "qa-reference", storagePaths: [`edit-requests/${id}/asset/clip.mp4`] } };
}
function submit(body: object) {
  return POST(new NextRequest("http://localhost:3158/api/editing/requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
}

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
  await deleteStorageObjects(paths);
  await prisma.$disconnect();
});

it("keeps real local storage bytes and one debit when the final four-credit receipt was lost", async () => {
  const { id, body } = await fixture(4);
  const first = await submit(body); expect(first.status).toBe(200);
  const receipt = await first.json();
  const retry = await submit(body); expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({ editRequestId: receipt.editRequestId, duplicate: true });
  expect(await headObject(body.storagePaths[0])).not.toBeNull();
  expect(await prisma.creditLedgerEntry.count({ where: { userId: id, type: "DEBIT" } })).toBe(1);
  expect(Number((await prisma.creditAccount.findUniqueOrThrow({ where: { userId: id } })).balanceCredits)).toBe(0);
});
it("keeps the fifth trial edit's real source and refuses a different identity without disclosure", async () => {
  const { id, body } = await fixture(30);
  await prisma.user.update({ where: { id }, data: { creatorTrialAcceptedAt: new Date(Date.now()-60000), trialEndsAt: new Date(Date.now()+86400000) } });
  await prisma.editRequest.createMany({ data: Array.from({ length: 4 }, (_, i) => ({ id: `${id}-${i}`, creatorUserId: id, referenceVideoId: "qa-ref", trialSubsidised: true, claimDeadlineAt: new Date(Date.now()+86400000) })) });
  const first = await submit(body); expect(first.status).toBe(200);
  const receipt = await first.json();
  expect((await submit(body)).status).toBe(200);
  expect((await submit({ ...body, referenceVideoId: "changed-reference" })).status).toBe(409);
  expect(await prisma.editRequest.count({ where: { creatorUserId: id, trialSubsidised: true } })).toBe(5);
  await fixture(0);
  const foreign = await submit(body); expect(foreign.status).not.toBe(200);
  expect(JSON.stringify(await foreign.json())).not.toContain(receipt.editRequestId);
  expect(await headObject(body.storagePaths[0])).not.toBeNull();
});
it("appends an eligible real clip exactly once and protects originals when extra material is refused", async () => {
  const { id, body } = await fixture(12);
  const first = await submit(body); expect(first.status).toBe(200);
  const receipt = await first.json();
  const extra = `edit-requests/${id}/extra/clip.mp4`; paths.push(extra);
  await uploadBuffer(extra, Buffer.alloc(4096, 2), "video/mp4");
  const extended = { ...body, storagePaths: [...body.storagePaths, extra] };
  const replies = await Promise.all([submit(extended), submit(extended)]);
  expect(replies.map(response => response.status)).toEqual([200,200]);
  expect(await prisma.editRequestAsset.count({ where: { editRequestId: receipt.editRequestId } })).toBe(2);
  await prisma.creditAccount.update({ where: { userId: id }, data: { balanceCredits: 0 } });
  const refusedExtra = `edit-requests/${id}/refused/clip.mp4`; paths.push(refusedExtra);
  await uploadBuffer(refusedExtra, Buffer.alloc(4096, 3), "video/mp4");
  expect((await submit({ ...extended, storagePaths: [...extended.storagePaths, refusedExtra] })).status).toBe(402);
  expect(await headObject(refusedExtra)).toBeNull();
  for (const path of extended.storagePaths) expect(await headObject(path)).not.toBeNull();
  expect(await prisma.creditLedgerEntry.count({ where: { userId: id, type: "DEBIT" } })).toBe(1);
});
