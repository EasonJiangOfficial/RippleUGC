import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { aggregateCreditPurposesInTx } from "@/lib/admin/person-reports";

if ((globalThis as typeof globalThis & { __qaPreflightInstalled?: boolean }).__qaPreflightInstalled !== true) {
  throw new Error("Run this rollback proof only through scripts/qa/infra/qa.sh tsx");
}

const rolledBack = new Error("QA_PROOF_ROLLBACK");

async function main() {
  const account = await prisma.creditAccount.findFirst({ select: { id: true, userId: true, balanceCredits: true } });
  if (!account) throw new Error("QA fixture has no credit account");
  const prefix = randomUUID();
  let proved = false;
  try {
    await prisma.$transaction(async tx => {
      const before = await aggregateCreditPurposesInTx(tx, account.userId);
      const amount = (purpose: string) => {
        const row = before.find(r => r.purpose === purpose);
        return { gross: row?.gross.toNumber() ?? 0, refunded: row?.refunded.toNumber() ?? 0 };
      };
      const editBefore = amount("EDIT");
      const postBefore = amount("PREMIUM_POST");
      for (const [suffix, type, action, value, refType] of [
        ["edit", "DEBIT", "EDIT", -4, "EDIT_JOB"],
        ["edit-refund", "REFUND", null, 2, "EDIT_JOB"],
        ["post", "DEBIT", "PREMIUM_POST", -1.5, "SCHEDULED_POST_GROUP"],
        ["post-refund", "REFUND", null, 0.5, "SCHEDULED_POST_GROUP"],
      ] as const) {
        await tx.$executeRaw`
          INSERT INTO "CreditLedgerEntry" (id, "creditAccountId", "userId", type,
            "amountCredits", "balanceAfterCredits", "rateVersion", action,
            "unitCount", "refType", "refId", "idempotencyKey", "createdAt")
          VALUES (${`qa-person:${prefix}:${suffix}`}, ${account.id}, ${account.userId},
            ${type}::"CreditEntryType", ${value}, ${account.balanceCredits}, 3,
            ${action}, ${type === "DEBIT" ? 1 : null}, ${refType},
            ${`${prefix}:${refType}`}, ${`qa-person:${prefix}:${suffix}`}, NOW())
        `;
      }
      const after = await aggregateCreditPurposesInTx(tx, account.userId);
      const edit = after.find(r => r.purpose === "EDIT");
      const post = after.find(r => r.purpose === "PREMIUM_POST");
      if (!edit || !post || edit.gross.toNumber() - editBefore.gross !== 4 ||
          edit.refunded.toNumber() - editBefore.refunded !== 2 ||
          post.gross.toNumber() - postBefore.gross !== 1.5 ||
          post.refunded.toNumber() - postBefore.refunded !== 0.5) {
        throw new Error("Actual SQL misattributed the QA debit/refund fixtures");
      }
      proved = true;
      throw rolledBack;
    });
  } catch (error) {
    if (error !== rolledBack) throw error;
  }
  if (!proved) throw new Error("QA proof did not run");
  const residue = await prisma.creditLedgerEntry.count({ where: { idempotencyKey: { startsWith: `qa-person:${prefix}` } } });
  if (residue !== 0) throw new Error("QA proof failed to roll back");
  console.log("QA credit SQL: EDIT gross 4/refund 2 and PREMIUM_POST gross 1.5/refund 0.5; transaction rolled back; zero residue");

  const original = await prisma.editorEarning.findFirst({ select: {
    editorUserId: true, editRequestId: true, amountCents: true,
  } });
  if (!original) throw new Error("QA fixture has no editor earning");
  const syntheticId = `qa-person-reclaim:${prefix}`;
  let reclaimed = false;
  try {
    await prisma.$transaction(async tx => {
      await tx.$executeRaw`
        INSERT INTO "EditorEarning" (id, "editorUserId", "editRequestId", "amountCents",
          currency, status, "forfeitedAt", "forfeitReason", "recordedAt", "createdAt", "updatedAt")
        VALUES (${syntheticId}, ${original.editorUserId}, ${original.editRequestId},
          ${original.amountCents}, 'USD', 'FORFEITED', NOW(), 'VOLUNTARY_RELEASE', NOW(), NOW(), NOW())
      `;
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT DISTINCT ON ("editRequestId") id
        FROM "EditorEarning" WHERE "editorUserId" = ${original.editorUserId}
          AND "editRequestId" = ${original.editRequestId}
        ORDER BY "editRequestId", CASE WHEN status = 'FORFEITED' THEN 1 ELSE 0 END,
                 "recordedAt" DESC, id DESC
      `;
      if (rows.length !== 1 || rows[0]?.id === syntheticId) {
        throw new Error("Repeated claim did not collapse to the live editor job");
      }
      reclaimed = true;
      throw rolledBack;
    });
  } catch (error) {
    if (error !== rolledBack) throw error;
  }
  if (!reclaimed || await prisma.editorEarning.count({ where: { id: syntheticId } }) !== 0) {
    throw new Error("QA editor proof failed or left residue");
  }
  console.log("QA repeated-claim SQL: one job chosen over a second forfeited accrual; transaction rolled back; zero residue");
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
