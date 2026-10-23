import { afterAll, beforeAll, expect, it } from "vitest";
import { makeTestPrisma } from "./db";
import type { Prisma } from "@prisma/client";
import { acquireEditorClaimLock, countActiveClaims, EDITOR_MAX_ACTIVE_CLAIMS } from "@/lib/editor/capacity";

const db = makeTestPrisma();
const suffix = `${process.pid}-${Date.now()}`;
const editorId = `editor-one-${suffix}`;
const creatorId = `creator-one-${suffix}`;
const postId = `post-one-${suffix}`;
const requestId = `request-one-${suffix}`;
const existingRequestIds = Array.from({ length: 5 }, (_, i) => `request-existing-${i}-${suffix}`);

beforeAll(async () => {
  await db.$connect();
  await db.user.createMany({ data: [
    { id: editorId, email: `${editorId}@ripple.test`, role: "CREATOR" },
    { id: creatorId, email: `${creatorId}@ripple.test`, role: "CREATOR" },
  ] });
  await db.scheduledPost.create({ data: {
    id: postId, userId: creatorId, description: "Named edit", scheduledAt: new Date(Date.now() + 86_400_000), creativePhase: "EDITING",
  } });
  await db.editRequest.create({ data: {
    id: requestId, creatorUserId: creatorId, referenceVideoId: "https://example.test/reference", status: "AVAILABLE",
    claimDeadlineAt: new Date(Date.now() + 86_400_000),
  } });
  await db.editRequest.createMany({ data: existingRequestIds.map((id) => ({
    id, creatorUserId: creatorId, referenceVideoId: "https://example.test/reference",
    status: "CLAIMED" as const, editorUserId: editorId,
    claimDeadlineAt: new Date(Date.now() + 86_400_000),
  })) });
});

afterAll(async () => {
  await db.editRequest.deleteMany({ where: { id: { in: [requestId, ...existingRequestIds] } } });
  await db.scheduledPost.deleteMany({ where: { id: postId } });
  await db.user.deleteMany({ where: { id: { in: [editorId, creatorId] } } });
  await db.$disconnect();
});

it("serializes a pool claim and named START at five jobs so only a sixth wins", async () => {
  expect(await countActiveClaims(editorId, db)).toBe(5);
  async function admit(write: (tx: Prisma.TransactionClient) => Promise<{ count: number }>) {
    return db.$transaction(async (tx) => {
      await acquireEditorClaimLock(tx, editorId);
      if (await countActiveClaims(editorId, tx) >= EDITOR_MAX_ACTIVE_CLAIMS) return false;
      return (await write(tx)).count === 1;
    });
  }

  const [claimed, started] = await Promise.all([
    admit((tx) => tx.editRequest.updateMany({ where: { id: requestId, status: "AVAILABLE", editorUserId: null }, data: { status: "CLAIMED", editorUserId: editorId } })),
    admit((tx) => tx.scheduledPost.updateMany({ where: { id: postId, editorState: "NOT_STARTED" }, data: { editorState: "IN_PROGRESS", editedByUserId: editorId } })),
  ]);
  expect(Number(claimed) + Number(started)).toBe(1);
  expect(await countActiveClaims(editorId, db)).toBe(6);
});
