/**
 * editing-intake-09 — THE /editing BOARD SAYS "Not sent yet" FOR A JOB THAT IS
 * IN THE POOL, PAID, AND (FOR BATCH ROWS) DOES NOT LIST IT AT ALL.
 *
 * Reproduced black-box on the lane: after `PATCH /api/posts/<id>
 * {footageAction:"HAND_OFF", handOffEditorUserId:"ripple:pool"}` returns
 * `{poolRequest:true, creditsCharged:4}`, `GET /api/creator/editing-queue`
 * still reports the row as `state:"READY_TO_SEND"` (the pool arm returns
 * before the footage patch is applied, so the row stays FILMING and carries no
 * marker of the request), and the board card reads "Not sent yet / Send clips
 * to Ripple editors · 4 credits" (scratchpad/qa-hunt/editing-intake/
 * boardtext.mjs). The five rows a batch planned with `autoEdit:true` (20
 * credits) are not on the board at all: they are NOT_STARTED, their material
 * is EditRequestAsset (not PostEditAsset), and the queue's OR-clause has no
 * `editRequests: { some: … }` term (app/api/creator/editing-queue/route.ts).
 *
 * This runs the real route handler against the lane database with only the
 * session resolver stubbed; it skips itself off a `_qa` database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";

const CREATOR = "qa-hunt-intake-09-creator";
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: vi.fn(async () => ({
    actingUserId: CREATOR,
    sessionUserId: CREATOR,
    scopeOrgId: null,
    impersonating: false,
    leaderId: null,
    error: null,
  })),
}));

import { GET } from "@/app/api/creator/editing-queue/route";

const ON_QA_DB = (process.env.DATABASE_URL ?? "").split("/").pop()?.includes("_qa") === true;
const POST_HANDOFF = "qa-hunt-intake-09-post-handoff";
const POST_BATCH = "qa-hunt-intake-09-post-batch";

describe.skipIf(!ON_QA_DB)("editing-intake-09 — a paid pool request is visible as such on the creator's board", () => {
  beforeAll(async () => {
    await prisma.editRequest.deleteMany({ where: { creatorUserId: CREATOR } });
    await prisma.scheduledPost.deleteMany({ where: { userId: CREATOR } });
    await prisma.user.deleteMany({ where: { id: CREATOR } });
    await prisma.user.create({
      data: { id: CREATOR, email: `${CREATOR}@qa.ripple.local`, name: "hunt 09", plan: "PRO", emailVerified: true, onboardingCompleted: true, isCreatorEnabled: true },
    });
    // The shape the pool HAND_OFF arm leaves behind: FILMING, a tray clip, a live request.
    await prisma.scheduledPost.create({
      data: {
        id: POST_HANDOFF, userId: CREATOR, description: "handed to the pool from /editing", scheduledAt: new Date(Date.now() + 2 * 86_400_000), status: "SCHEDULED", creativePhase: "FILMING",
        editAssets: { create: { kind: "VIDEO", storagePath: `${CREATOR}/edit-assets/${POST_HANDOFF}/clip.mp4`, filename: "clip.mp4", contentType: "video/mp4", sizeBytes: 100, uploadedAt: new Date() } },
      },
    });
    await prisma.editRequest.create({
      data: { id: "qa-hunt-intake-09-er-handoff", creatorUserId: CREATOR, scheduledPostId: POST_HANDOFF, referenceVideoId: "https://www.tiktok.com/@r/video/1", status: "AVAILABLE", creditsCharged: 4, claimDeadlineAt: new Date(Date.now() + 86_400_000), autoEdit: false, autoEditStage: null },
    });
    // The shape batch-plan leaves behind: NOT_STARTED, no tray, material on the request.
    await prisma.scheduledPost.create({
      data: { id: POST_BATCH, userId: CREATOR, description: "planned by a batch with autoEdit", scheduledAt: new Date(Date.now() + 3 * 86_400_000), status: "SCHEDULED", creativePhase: "NOT_STARTED" },
    });
    await prisma.editRequest.create({
      data: { id: "qa-hunt-intake-09-er-batch", creatorUserId: CREATOR, scheduledPostId: POST_BATCH, referenceVideoId: "https://www.tiktok.com/@r/video/2", status: "AVAILABLE", creditsCharged: 4, claimDeadlineAt: new Date(Date.now() + 86_400_000), autoEdit: true, autoEditStage: "PENDING", batchGroupId: "qa-hunt-09-batch" },
    });
  });
  afterAll(async () => {
    await prisma.editRequest.deleteMany({ where: { creatorUserId: CREATOR } });
    await prisma.scheduledPost.deleteMany({ where: { userId: CREATOR } });
    await prisma.user.deleteMany({ where: { id: CREATOR } });
    await prisma.$disconnect();
  });

  it("control — the board answers for this creator and lists the hand-off row", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { rows: Array<{ id: string; state: string }> };
    expect(body.rows.some((r) => r.id === POST_HANDOFF)).toBe(true);
  });

  it("editing-intake-09a — a row with a live pool request is not 'READY_TO_SEND'", async () => {
    const body = (await (await GET()).json()) as { rows: Array<{ id: string; state: string }> };
    const row = body.rows.find((r) => r.id === POST_HANDOFF);
    // INVARIANT: the creator paid 4 credits and the job is in the pool; the
    // board must not offer to send it again. Today: "READY_TO_SEND".
    expect(row?.state).not.toBe("READY_TO_SEND");
  });

  it("editing-intake-09b — a batch-planned row with a live pool request is on the board", async () => {
    const body = (await (await GET()).json()) as { rows: Array<{ id: string }> };
    // INVARIANT: every row with a live EditRequest is a job the creator can
    // follow on /editing. Today the batch row is absent.
    expect(body.rows.some((r) => r.id === POST_BATCH)).toBe(true);
  });
});
