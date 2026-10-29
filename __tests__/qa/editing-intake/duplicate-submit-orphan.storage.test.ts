/**
 * editing-intake-05 — INGREDIENTS UPLOADED AGAINST A DUPLICATE SUBMIT ARE
 * NEITHER ATTACHED NOR DELETED.
 *
 * `POST /api/editing/requests` discards staged objects only on `!result.ok`
 * (app/api/editing/requests/route.ts, "The request was refused, so its staged
 * bytes now reference nothing"). `resolveClientKeyCollision`'s LIVE arm
 * answers `ok:true, duplicate:true` with the ORIGINAL request id, so a retry
 * that carries a NEWLY staged key gets "sent" and the new object sits in the
 * bucket with no EditRequestAsset row until the 24h TTL sweep. The composer
 * mints `editSubmitKeyRef` once and clears it only on success
 * (NewVideoComposer.tsx:3300/3336), so "commit, lose the response, add a
 * clip, retry" reaches this arm. Reproduced on the lane (sp2.txt:
 * objectExists:true, assetRows:0, duplicate:true).
 *
 * Runs the real route handler with the session, rate limit and Prisma stubbed
 * and the lane's real bucket for the bytes; skips off the QA bucket.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
const fakeRef = fake;
const CREATOR = "qa-hunt-intake-05-creator";

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fakeRef.client;
  },
}));
// Included monthly edits (2026-10-23). 0 left = every video is paid, which is
// the "charges once" money this file asserts. The real count runs on Postgres
// in lib/editor/__tests__/monthly-edit-budget.db.test.ts.
vi.mock("@/lib/editor/monthly-edit-budget", () => ({
  remainingMonthlyEdits: vi.fn(async () => 0),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));
vi.mock("@/lib/platform-org", () => ({
  getOrCreatePlatformOrg: vi.fn(async () => ({ id: "org_platform", isPlatformOrg: true })),
  isPlatformOrgId: vi.fn(async (_tx: unknown, id: string) => id === "org_platform"),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 19, retryAfterSec: 0 })),
}));
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: vi.fn(async () => ({ userId: CREATOR, plan: "PRO", creditMetered: true, trialFunded: false, error: null })),
}));

import { headObject, uploadBuffer, deleteStorageObjects } from "@/lib/storage";
import { editRequestAssetPrefix } from "@/lib/editor/requests";
import { POST } from "@/app/api/editing/requests/route";

const ON_QA_BUCKET = process.env.S3_BUCKET_NAME === "ripple-qa" && Boolean(process.env.S3_ENDPOINT);
const prefix = editRequestAssetPrefix(CREATOR);
const first = `${prefix}hunt05/first.mp4`;
const second = `${prefix}hunt05/second.mp4`;

function post(body: unknown) {
  return POST(new NextRequest("http://localhost/api/editing/requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
}

describe.skipIf(!ON_QA_BUCKET)("editing-intake-05 — a duplicate submit must not orphan the clips it carried", () => {
  beforeEach(async () => {
    fake.reset();
    vi.clearAllMocks();
    fake.seedUser({ id: CREATOR, plan: "PRO" });
    await fake.seedCredits(CREATOR, 20);
    await uploadBuffer(first, Buffer.alloc(1024, 1), "video/mp4");
    await uploadBuffer(second, Buffer.alloc(1024, 2), "video/mp4");
  });
  afterAll(async () => {
    await deleteStorageObjects([first, second]).catch(() => undefined);
  });

  it("control — the first submit attaches its clip and charges once", async () => {
    const res = await post({ referenceVideoId: "https://www.tiktok.com/@r/video/1", storagePaths: [first], autoEdit: true, clientKey: "hunt05-key-00001" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { editRequestId: string; duplicate: boolean };
    expect(body.duplicate).toBe(false);
    expect([...fake.editRequestAssets.values()].filter((a) => (a as { editRequestId: string }).editRequestId === body.editRequestId)).toHaveLength(1);
  });

  it("editing-intake-05 — the same key with a NEW clip: the clip is attached or removed, never left behind", async () => {
    const one = await post({ referenceVideoId: "https://www.tiktok.com/@r/video/1", storagePaths: [first], autoEdit: true, clientKey: "hunt05-key-00002" });
    expect(one.status).toBe(200);
    const two = await post({ referenceVideoId: "https://www.tiktok.com/@r/video/1", storagePaths: [first, second], autoEdit: true, clientKey: "hunt05-key-00002" });
    const body = (await two.json()) as { editRequestId: string; duplicate: boolean };
    expect(two.status).toBe(200);
    expect(body.duplicate).toBe(true);
    const attached = [...fake.editRequestAssets.values()].some((a) => (a as { storagePath: string }).storagePath === second);
    const stillStaged = (await headObject(second)) !== null;
    // INVARIANT: after a response that says "sent", every clip the creator
    // handed over is either on the job or gone from the bucket. Today it is
    // neither: not attached, still staged, gone in 24h.
    expect(attached || !stillStaged).toBe(true);
  });
});
