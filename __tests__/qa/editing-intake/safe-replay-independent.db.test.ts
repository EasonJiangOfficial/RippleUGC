import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { acquireTrialSubsidyLock } from "@/lib/editor/trial-subsidy";

const session = vi.hoisted(() => vi.fn());
const liveObjects = vi.hoisted(() => new Set<string>());
const pauseVerify = vi.hoisted(() => ({ active: false, reached: () => {}, resume: Promise.resolve() }));
const storage = vi.hoisted(() => ({
  headObject: vi.fn(async (path: string) => liveObjects.has(path) ? { contentType: "video/mp4", contentLength: 4096 } : null),
  deleteStorageObjects: vi.fn(async (paths: string[]) => { paths.forEach(path => liveObjects.delete(path)); return { deleted: paths.length, errors: [] }; }),
}));
vi.mock("@/lib/editor/creator-session", () => ({ requireCreatorWithPlan: session }));
vi.mock("@/lib/storage", () => storage);
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/notification-service", () => ({ createNotification: async () => ({ ok: true }) }));
// Every edit is over the month's included edits, so each one is paid. A limit
// of 0 now pauses editing (ruling: "null = unlimited, 0 = editing paused").
vi.mock("@/lib/editor/monthly-edit-budget", () => ({ remainingMonthlyEdits: async () => 0 }));
vi.mock("@/lib/editor/ingredient-storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/editor/ingredient-storage")>();
  return { ...actual, verifyIngredientObjects: async (...args: Parameters<typeof actual.verifyIngredientObjects>) => {
    const result = await actual.verifyIngredientObjects(...args);
    if (pauseVerify.active && result.ok) { pauseVerify.active = false; pauseVerify.reached(); await pauseVerify.resume; }
    return result;
  } };
});
import { POST } from "@/app/api/editing/requests/route";
import { discardIngredientObjects } from "@/lib/editor/ingredient-storage";

const db = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (!["localhost", "127.0.0.1"].includes(db.hostname) || !db.pathname.endsWith("_qa_waveoneverify")) throw Error("Requires the sealed disposable waveoneverify database");
const users: string[] = [];
async function fixture(credits = 4) {
  const id = `qa-independent-replay-${randomUUID()}`; users.push(id);
  await prisma.user.create({ data: { id, email: `${id}@qa.ripple.local`, role: "CREATOR", plan: "MAX", emailVerified: true, onboardingCompleted: true } });
  await prisma.creditAccount.create({ data: { userId: id, balanceCredits: credits } });
  session.mockResolvedValue({ userId: id, plan: "MAX", creditMetered: true, error: null });
  liveObjects.add(`edit-requests/${id}/asset/clip.mp4`);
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

it("cannot commit a paid request with missing source when cleanup wins after HEAD verification", async () => {
  const { id, body } = await fixture();
  let verified!: () => void;
  const reached = new Promise<void>(resolve => { verified = resolve; });
  let release!: () => void;
  pauseVerify.resume = new Promise<void>(resolve => { release = resolve; });
  pauseVerify.reached = verified;
  pauseVerify.active = true;
  const first = submit(body);
  await reached;
  let refused: Response;
  try {
    refused = await submit({ ...body, clientKey: randomUUID(), autoEdit: false });
    expect(refused.status).toBe(400);
    expect(liveObjects.has(body.storagePaths[0])).toBe(false);
  } finally { release(); }
  const accepted = await first;
  const stored = await prisma.editRequestAsset.findMany({ where: { request: { creatorUserId: id } } });
  // Either the first request is safely refused without charge, or its committed
  // input must still exist. A success with missing bytes loses the creator's work.
  expect({ successful: accepted.status === 200, missingInputs: stored.filter(asset => !liveObjects.has(asset.storagePath)).length })
    .not.toEqual({ successful: true, missingInputs: 1 });
});
it("recovers an earlier exact submitted clip set after an eligible append changed the stored asset set", async () => {
  const { id, body } = await fixture(12);
  const first = await submit(body); expect(first.status).toBe(200);
  const receipt = await first.json();
  const extra = `edit-requests/${id}/extra/clip.mp4`; liveObjects.add(extra);
  expect((await submit({ ...body, storagePaths: [...body.storagePaths, extra] })).status).toBe(200);
  await prisma.creditAccount.update({ where: { userId: id }, data: { balanceCredits: 0 } });
  const replay = await submit(body);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({ editRequestId: receipt.editRequestId, duplicate: true });
  expect(await prisma.creditLedgerEntry.count({ where: { userId: id, type: "DEBIT" } })).toBe(1);
  expect(body.storagePaths.every(path => liveObjects.has(path))).toBe(true);
});
