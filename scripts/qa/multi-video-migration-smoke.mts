/** Run only through qa.sh on an isolated multivideo_backfill QA lane. */
import { PrismaClient } from "@prisma/client";
import { currentDeliveredVideoCount, currentDeliveryPaths } from "../../lib/editor/delivery-state";

if (!process.env.QA_LANE?.startsWith("multivideo_backfill")) {
  throw new Error("Use an isolated multivideo_backfill QA lane.");
}
const db = new PrismaClient();
const legacyId = "qa-multivideo-legacy-row";
const legacyPath = `edit-deliveries/${legacyId}/old.mp4`;

try {
  if (process.argv[2] === "seed") {
    await db.$executeRaw`
      INSERT INTO "EditRequest" (
        "id", "referenceVideoId", "status", "deliveredAssetPath",
        "editorUserId", "claimedAt", "deliveredAt", "claimDeadlineAt",
        "createdAt", "updatedAt", "creditsCharged"
      ) VALUES (
        ${legacyId}, 'qa-reference', 'DELIVERED', ${legacyPath},
        (SELECT "id" FROM "User" LIMIT 1), CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 4
      )`;
    console.log("seeded one QA-only legacy delivered request");
  } else if (process.argv[2] === "check") {
    const [row] = await db.$queryRaw<Array<{
      videoCount: number; deliveredVideoCount: number; creditsCharged: number;
      assetPath: string | null; rls: boolean; policies: number; publicGrant: boolean;
      immutableTrigger: boolean;
    }>>`
      SELECT r."videoCount", r."deliveredVideoCount", r."creditsCharged",
        d."assetPath",
        (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'EditRequestDelivery') AS rls,
        (SELECT count(*)::int FROM pg_policies
          WHERE schemaname = 'public' AND tablename = 'EditRequestDelivery') AS policies,
        EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace,
          LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
          WHERE n.nspname = 'public' AND c.relname = 'EditRequestDelivery'
          AND a.grantee = 0 AND a.privilege_type = 'SELECT') AS "publicGrant",
        EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
          WHERE c.relname = 'EditRequest' AND t.tgname = 'EditRequest_videoCount_immutable'
          AND t.tgenabled = 'O') AS "immutableTrigger"
      FROM "EditRequest" r LEFT JOIN "EditRequestDelivery" d
        ON d."editRequestId" = r."id" AND d."index" = 0
      WHERE r."id" = ${legacyId}`;
    if (!row || row.videoCount !== 1 || row.deliveredVideoCount !== 1 ||
        row.creditsCharged !== 4 || row.assetPath !== legacyPath ||
        !row.rls || row.policies !== 0 || row.publicGrant || !row.immutableTrigger) {
      throw new Error(`Migration smoke failed: ${JSON.stringify(row)}`);
    }
    console.log("QA migration smoke passed: legacy charge 4, counts 1/1, slot preserved, RLS private, trigger enabled");
  } else if (process.argv[2] === "old-client-overlap") {
    // The old app writes the root only. It does not know either new column or
    // the child table; execute its update shape after the migration is applied.
    await db.editRequest.update({ where: { id: legacyId }, data: {
      status: "CLAIMED", deliveredAssetPath: null, deliveredAt: null,
    } });
    const revised = await db.editRequest.findUniqueOrThrow({ where: { id: legacyId },
      select: { status: true, videoCount: true, deliveredVideoCount: true,
        deliveredAssetPath: true, deliveries: { select: { index: true, assetPath: true } } } });
    if (currentDeliveryPaths(revised).length !== 0 || currentDeliveredVideoCount(revised) !== 0) {
      throw new Error("Old-client revision exposed stale delivered slot/count");
    }
    const newPath = `edit-deliveries/${legacyId}/old-client-redelivery.mp4`;
    await db.editRequest.update({ where: { id: legacyId }, data: {
      status: "DELIVERED", deliveredAssetPath: newPath, deliveredAt: new Date(),
    } });
    const redelivered = await db.editRequest.findUniqueOrThrow({ where: { id: legacyId },
      select: { status: true, videoCount: true, deliveredVideoCount: true,
        deliveredAssetPath: true, deliveries: { select: { index: true, assetPath: true } }, creditsCharged: true } });
    if (redelivered.deliveries[0]?.assetPath !== legacyPath ||
        currentDeliveryPaths(redelivered)[0]?.assetPath !== newPath ||
        currentDeliveredVideoCount(redelivered) !== 1 || redelivered.creditsCharged !== 4) {
      throw new Error(`Old-client redelivery compatibility failed: ${JSON.stringify(redelivered)}`);
    }
    const lateId = "qa-multivideo-old-client-late-row";
    const latePath = `edit-deliveries/${lateId}/late.mp4`;
    await db.$executeRaw`
      INSERT INTO "EditRequest" (
        "id", "referenceVideoId", "status", "deliveredAssetPath",
        "editorUserId", "claimedAt", "deliveredAt", "claimDeadlineAt",
        "createdAt", "updatedAt", "creditsCharged"
      ) VALUES (
        ${lateId}, 'qa-reference', 'DELIVERED', ${latePath},
        (SELECT "id" FROM "User" LIMIT 1), CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 4
      ) ON CONFLICT ("id") DO UPDATE SET "deliveredAssetPath" = ${latePath}`;
    const late = await db.editRequest.findUniqueOrThrow({ where: { id: lateId },
      select: { status: true, videoCount: true, deliveredVideoCount: true,
        deliveredAssetPath: true, deliveries: { select: { index: true, assetPath: true } } } });
    if (late.deliveries.length !== 0 || currentDeliveryPaths(late)[0]?.assetPath !== latePath ||
        currentDeliveredVideoCount(late) !== 1) {
      throw new Error(`Old-client post-migration delivery compatibility failed: ${JSON.stringify(late)}`);
    }
    console.log("QA overlap smoke passed: old-client revision/redelivery and late delivery, latest root and count one without repricing");
  } else if (process.argv[2] === "old-client-multi-negative") {
    const requestId = "qa-multivideo-old-app-negative";
    await db.$executeRaw`
      INSERT INTO "EditRequest" (
        "id", "referenceVideoId", "status", "claimDeadlineAt", "createdAt", "updatedAt", "videoCount"
      ) VALUES (${requestId}, 'qa-reference', 'AVAILABLE', CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 2)
      ON CONFLICT ("id") DO NOTHING`;
    const editor = await db.user.findFirst({ select: { id: true } });
    if (!editor) throw new Error("QA lane needs a user for the legacy claim shape");
    let underpaidRefused = false;
    try {
      await db.editorEarning.create({ data: {
        editorUserId: editor.id, editRequestId: requestId,
        amountCents: 350, rateVersion: 3, status: "RECORDED",
      } });
    } catch { underpaidRefused = true; }
    if (!underpaidRefused) throw new Error("Old app underpaid a two-output job");
    let incompleteRefused = false;
    try {
      await db.editRequest.update({ where: { id: requestId }, data: {
        status: "DELIVERED", deliveredAssetPath: `edit-deliveries/${requestId}/one.mp4`,
        deliveredAt: new Date(), deliveredVideoCount: 1,
      } });
    } catch { incompleteRefused = true; }
    if (!incompleteRefused) throw new Error("Old app completed a two-output job with one cut");
    const row = await db.editRequest.findUniqueOrThrow({ where: { id: requestId }, select: { status: true } });
    if (row.status !== "AVAILABLE") throw new Error("Rejected old delivery changed request status");
    console.log("QA old-client negative passed: underpaid earning and one-cut delivery both rolled back");
  } else {
    throw new Error("Use seed or check.");
  }
} finally {
  await db.$disconnect();
}
