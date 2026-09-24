/** Destructive only inside a disposable, isolated QA lane; reset that lane after run. */
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { assertMultiVideoQaLane } from "./assert-multi-video-lane";
import {
  cancelEditRequestByCreator,
  claimEditRequest,
  createEditRequest,
  deliverEditRequest,
  editDeliveryPrefix,
  requestEditRevision,
} from "../../lib/editor/requests";

assertMultiVideoQaLane("multivideo_backfill3");
const db = new PrismaClient();
const creator = "qa-user-creator-editing-delivery";
const editor = "qa-user-editor-editing-delivery";
const prefix = `qa-multivideo-domain-${Date.now()}`;
const postIds = [`${prefix}-post-0`, `${prefix}-post-1`];
const paths = postIds.map((_, i) => `edit-requests/${creator}/${prefix}-ingredient-${i}.mp4`);
const assets = paths.map((storagePath, i) => ({
  storagePath, filename: `raw-${i}.mp4`, contentType: "video/mp4", sizeBytes: 4, kind: "VIDEO",
}));
const before = await db.creditAccount.findUniqueOrThrow({ where: { userId: creator }, select: { balanceCredits: true } });
try {
  for (const [i, id] of postIds.entries()) {
    await db.scheduledPost.create({ data: {
      id, userId: creator, description: "QA multi-output source", scheduledAt: new Date(Date.now() + 86400000),
      referenceVideoId: `qa-reference-${i}`, referenceVideoType: "TREND_VIDEO",
    } });
    await db.postEditAsset.create({ data: {
      scheduledPostId: id, kind: "VIDEO", storagePath: `${creator}/edit-assets/${prefix}-${i}.mp4`,
      filename: `source-${i}.mp4`, contentType: "video/mp4", sizeBytes: 4, uploadedAt: new Date(),
    } });
  }
  const submit = (key: string) => createEditRequest({
    creatorUserId: creator, plan: "MAX", referenceVideoId: "qa-reference-0", referenceVideoType: "TREND_VIDEO",
    scheduledPostId: postIds[0], plannedPostIds: postIds, ingredientGroups: paths.map(path => [path]),
    assets, videoCount: 2, autoEdit: true, clientKey: key,
  });
  const first = await submit(`${prefix}-first`);
  assert(first.ok, JSON.stringify(first));
  assert.equal(first.creditsCharged, 8);
  const duplicate = await submit(`${prefix}-first`);
  assert(duplicate.ok && duplicate.duplicate, JSON.stringify(duplicate));
  const active = await submit(`${prefix}-competing`);
  assert(!active.ok && active.status === 409, JSON.stringify(active));
  const afterFirst = await db.creditAccount.findUniqueOrThrow({ where: { userId: creator }, select: { balanceCredits: true } });
  assert.equal(Number(afterFirst.balanceCredits), Number(before.balanceCredits) - 8);
  const cancelled = await cancelEditRequestByCreator(first.editRequestId, creator);
  assert(cancelled.ok, JSON.stringify(cancelled));
  assert.equal(cancelled.refundedCredits, 8);
  const afterRefund = await db.creditAccount.findUniqueOrThrow({ where: { userId: creator }, select: { balanceCredits: true } });
  assert.equal(Number(afterRefund.balanceCredits), Number(before.balanceCredits));
  const second = await submit(`${prefix}-second`);
  assert(second.ok && !second.duplicate, JSON.stringify(second));
  const links = await db.scheduledPost.findMany({ where: { id: { in: postIds } }, select: { batchEditRequestId: true } });
  assert(links.every(link => link.batchEditRequestId === second.editRequestId));
  // QA's seeded editor is intentionally unlinked. A synthetic linked account
  // reaches the real onboarding predicate; the sealed QA Discord stub reports
  // an indeterminate service result, which allows work but never payout.
  await db.user.update({ where: { id: editor }, data: { discordUserId: `${Date.now()}123456` } });
  if (!await db.editorTaxForm.findFirst({ where: { userId: editor, status: "FILED" } })) {
    await db.editorTaxForm.create({ data: {
      userId: editor, formType: "W9", status: "FILED", formStoragePath: `editor-tax-forms/${prefix}/form.pdf`,
      contentType: "application/pdf", sizeBytes: 4, uploadedAt: new Date(),
    } });
  }
  const claim = await claimEditRequest(second.editRequestId, editor, null);
  assert(claim.ok, JSON.stringify(claim));
  const earning = await db.editorEarning.findFirstOrThrow({ where: { editRequestId: second.editRequestId } });
  assert.equal(earning.amountCents, 700);
  const cuts = [0, 1].map(i => `${editDeliveryPrefix(second.editRequestId)}cut-${i}.mp4`);
  const partial = await deliverEditRequest(second.editRequestId, editor, null, { assetPaths: cuts.slice(0, 1) });
  assert(!partial.ok);
  const [delivered, lateCancel] = await Promise.all([
    deliverEditRequest(second.editRequestId, editor, null, { assetPaths: cuts }),
    cancelEditRequestByCreator(second.editRequestId, creator),
  ]);
  assert(delivered.ok, JSON.stringify(delivered));
  assert(!lateCancel.ok, JSON.stringify(lateCancel));
  const row = await db.editRequest.findUniqueOrThrow({ where: { id: second.editRequestId }, include: { deliveries: true } });
  assert.equal(row.deliveredVideoCount, 2);
  assert.equal(row.deliveries.length, 2);
  const mapped = await db.scheduledPost.findMany({ where: { id: { in: postIds } }, select: { id: true, editedVideo: { select: { storagePath: true } } } });
  assert.deepEqual(mapped.sort((a,b) => a.id.localeCompare(b.id)).map(post => post.editedVideo?.storagePath), cuts);
  const revised = await requestEditRevision(second.editRequestId, creator, "Please revise both outputs");
  assert(revised.ok, JSON.stringify(revised));
  const rewound = await db.scheduledPost.findMany({ where: { id: { in: postIds } }, select: { editedVideoId: true } });
  assert(rewound.every(post => post.editedVideoId === null));
  const competingIds = [`${prefix}-race-0`, `${prefix}-race-1`];
  const competingPaths = competingIds.map((_, i) => `edit-requests/${creator}/${prefix}-race-ingredient-${i}.mp4`);
  for (const [i, id] of competingIds.entries()) {
    await db.scheduledPost.create({ data: {
      id, userId: creator, description: "QA competing source", scheduledAt: new Date(Date.now() + 86400000),
      referenceVideoId: `qa-race-reference-${i}`, referenceVideoType: "TREND_VIDEO",
    } });
    await db.postEditAsset.create({ data: {
      scheduledPostId: id, kind: "VIDEO", storagePath: `${creator}/edit-assets/${prefix}-race-${i}.mp4`,
      filename: `race-source-${i}.mp4`, contentType: "video/mp4", sizeBytes: 4, uploadedAt: new Date(),
    } });
  }
  const beforeRace = await db.creditAccount.findUniqueOrThrow({ where: { userId: creator }, select: { balanceCredits: true } });
  const compete = (key: string) => createEditRequest({
    creatorUserId: creator, plan: "MAX", referenceVideoId: "qa-race-reference-0", referenceVideoType: "TREND_VIDEO",
    scheduledPostId: competingIds[0], plannedPostIds: competingIds,
    ingredientGroups: competingPaths.map(path => [path]),
    assets: competingPaths.map((storagePath, i) => ({ ...assets[i], storagePath })),
    videoCount: 2, autoEdit: true, clientKey: key,
  });
  const rivals = await Promise.all([compete(`${prefix}-rival-a`), compete(`${prefix}-rival-b`)]);
  assert.equal(rivals.filter(result => result.ok).length, 1, JSON.stringify(rivals));
  assert.equal(rivals.filter(result => !result.ok && result.status === 409).length, 1, JSON.stringify(rivals));
  const afterRace = await db.creditAccount.findUniqueOrThrow({ where: { userId: creator }, select: { balanceCredits: true } });
  assert.equal(Number(afterRace.balanceCredits), Number(beforeRace.balanceCredits) - 8);
  console.log("QA domain smoke passed: 8-credit charge/refund/recharge; keyed and concurrent competing intake; 700-cent claim; two indexed cuts; revision rewound both originals; cancel/deliver race did not refund claimed work");
} finally {
  await db.$disconnect();
}
