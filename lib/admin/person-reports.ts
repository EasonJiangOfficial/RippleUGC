import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { PARTNER_PROVIDER } from "@/lib/connected-account/rails";
import type { CreatorPersonReport, EditorJobRow, EditorPersonReport, PersonReportPage } from "./person-report-types";

const PAGE_SIZE = 25 as const;
type Tx = Prisma.TransactionClient;
const page = <T>(rows: T[], number: number, total: number): PersonReportPage<T> => ({
  rows, page: number, pageSize: PAGE_SIZE, total, hasMore: number * PAGE_SIZE < total,
});
const skip = (number: number) => (number - 1) * PAGE_SIZE;
const iso = (value: Date | null) => value?.toISOString() ?? null;

async function getUser(tx: Tx, userId: string) {
  return tx.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true } });
}

/** Actual report SQL, exposed for transaction-rolled-back QA accounting proof. */
export async function aggregateCreditPurposesInTx(tx: Tx, userId: string) {
  return tx.$queryRaw<Array<{ purpose: string; gross: Prisma.Decimal; refunded: Prisma.Decimal }>>`
    WITH debits AS (
      SELECT "refType", "refId", COALESCE(action, 'UNKNOWN') AS purpose,
             -"amountCredits" AS amount
      FROM "CreditLedgerEntry"
      WHERE "userId" = ${userId} AND type = 'DEBIT'
    ), reference_purpose AS (
      SELECT "refType", "refId",
             CASE WHEN COUNT(DISTINCT purpose) = 1 THEN MIN(purpose)
                  ELSE 'UNATTRIBUTED_REFUND' END AS purpose
      FROM debits WHERE "refType" IS NOT NULL AND "refId" IS NOT NULL
      GROUP BY "refType", "refId"
    ), movements AS (
      SELECT purpose, amount AS gross, 0::numeric AS refunded FROM debits
      UNION ALL
      SELECT COALESCE(rp.purpose, 'UNATTRIBUTED_REFUND'), 0::numeric,
             r."amountCredits"
      FROM "CreditLedgerEntry" r
      LEFT JOIN reference_purpose rp ON rp."refType" = r."refType" AND rp."refId" = r."refId"
      WHERE r."userId" = ${userId} AND r.type = 'REFUND'
    )
    SELECT purpose, SUM(gross) AS gross, SUM(refunded) AS refunded
    FROM movements GROUP BY purpose ORDER BY purpose
  `;
}

export async function readCreatorPersonReport(userId: string, ledgerPage: number, dealsPage: number): Promise<CreatorPersonReport | null> {
  return prisma.$transaction(async tx => {
    const user = await getUser(tx, userId);
    if (!user) return null;
    const [account, ledgerRows, ledgerTotal, deals, dealsTotal, boostedDealCount, activeAccountCount] = await Promise.all([
      tx.creditAccount.findUnique({ where: { userId }, select: { balanceCredits: true } }),
      tx.creditLedgerEntry.findMany({ where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: skip(ledgerPage), take: PAGE_SIZE,
        select: { id: true, type: true, action: true, amountCredits: true, balanceAfterCredits: true, refType: true, refId: true, createdAt: true } }),
      tx.creditLedgerEntry.count({ where: { userId } }),
      tx.campaign.findMany({ where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: skip(dealsPage), take: PAGE_SIZE,
        select: { id: true, name: true, fulfilment: true, archivedAt: true, boostedAt: true } }),
      tx.campaign.count({ where: { userId } }),
      tx.campaign.count({ where: { userId, fulfilment: "BOOSTED", archivedAt: null } }),
      tx.connectedAccount.count({ where: { userId, provider: PARTNER_PROVIDER, accessToken: "", disconnectedAt: null,
        campaign: { fulfilment: "BOOSTED", archivedAt: null } } }),
    ]);
    const dealIds = deals.map(d => d.id);
    const [allAccountGroups, partnerAccountGroups] = dealIds.length ? await Promise.all([
      tx.connectedAccount.groupBy({ by: ["campaignId"],
        where: { userId, campaignId: { in: dealIds }, disconnectedAt: null }, _count: { _all: true } }),
      tx.connectedAccount.groupBy({ by: ["campaignId"],
        where: { userId, campaignId: { in: dealIds }, provider: PARTNER_PROVIDER,
          accessToken: "", disconnectedAt: null }, _count: { _all: true } }),
    ]) : [[], []];
    // Totals require all debit/refund entries; the display page is never a source of totals.
    const [purposeRows, balanceSum] = await Promise.all([
      aggregateCreditPurposesInTx(tx, userId),
      tx.creditLedgerEntry.aggregate({ where: { userId }, _sum: { amountCredits: true } }),
    ]);
    const derivedBalanceCredits = balanceSum._sum.amountCredits?.toNumber() ?? 0;
    const balanceCredits = account?.balanceCredits.toNumber() ?? 0;
    const byPurpose = purposeRows.map(r => ({ purpose: r.purpose,
      grossUsedCredits: r.gross.toNumber(), refundedCredits: r.refunded.toNumber(),
      netUsedCredits: r.gross.minus(r.refunded).toNumber() }));
    return {
      view: "creator", user,
      credits: { balanceCredits, derivedBalanceCredits, inSync: balanceCredits === derivedBalanceCredits,
        grossUsedCredits: byPurpose.reduce((n, r) => n + r.grossUsedCredits, 0),
        refundedCredits: byPurpose.reduce((n, r) => n + r.refundedCredits, 0),
        netUsedCredits: byPurpose.reduce((n, r) => n + r.netUsedCredits, 0), byPurpose },
      ledger: page(ledgerRows.map(r => ({ ...r, type: r.type, amountCredits: r.amountCredits.toNumber(),
        balanceAfterCredits: r.balanceAfterCredits.toNumber(), createdAt: r.createdAt.toISOString() })), ledgerPage, ledgerTotal),
      boosted: { dealCount: boostedDealCount, activeAccountCount },
      deals: page(deals.map(d => ({ id: d.id, name: d.name, fulfilment: d.fulfilment, archived: d.archivedAt !== null,
        boostedAt: iso(d.boostedAt), activeAccountCount:
          (d.fulfilment === "BOOSTED" ? partnerAccountGroups : allAccountGroups)
            .find(a => a.campaignId === d.id)?._count._all ?? 0 })), dealsPage, dealsTotal),
    };
  }, { isolationLevel: "RepeatableRead" });
}

export async function readEditorPersonReport(userId: string, jobsPage: number, requestsPage: number): Promise<EditorPersonReport | null> {
  return prisma.$transaction(async tx => {
    const user = await getUser(tx, userId);
    if (!user) return null;
    // Earning rows retain historical editor attribution when a released request is re-claimed.
    type HistoryRow = { id: string; source: string; status: string; title: string | null;
      creatorUserId: string | null; orgId: string | null; at: Date;
      earningCents: number | null; earningStatus: string | null };
    const [jobsPageRows, requests, requestsTotal, earningBuckets, marketplaceCountRows, orgCount, legacyCount] = await Promise.all([
      tx.$queryRaw<HistoryRow[]>`
        WITH attributed_earnings AS (
          SELECT DISTINCT ON ("editRequestId") id, "editRequestId", "amountCents", status, "recordedAt"
          FROM "EditorEarning" WHERE "editorUserId" = ${userId}
          ORDER BY "editRequestId", CASE WHEN status = 'FORFEITED' THEN 1 ELSE 0 END,
                   "recordedAt" DESC, id DESC
        ), history AS (
          SELECT e."editRequestId" AS id, 'marketplace'::text AS source,
                 CASE WHEN e.status = 'FORFEITED' THEN 'RELEASED' ELSE r.status END AS status,
                 r.title, r."creatorUserId", r."brandId" AS "orgId", e."recordedAt" AS at,
                 e."amountCents" AS "earningCents", e.status AS "earningStatus",
                 e.id AS sort_id
          FROM attributed_earnings e JOIN "EditRequest" r ON r.id = e."editRequestId"
          UNION ALL
          SELECT r.id, 'marketplace', r.status, r.title, r."creatorUserId", r."brandId",
                 COALESCE(r."claimedAt", r."createdAt"), NULL::integer, NULL::text, r.id
          FROM "EditRequest" r WHERE r."editorUserId" = ${userId}
            AND NOT EXISTS (SELECT 1 FROM "EditorEarning" e
                            WHERE e."editRequestId" = r.id AND e."editorUserId" = ${userId})
          UNION ALL
          SELECT p.id, 'org', p."editorState", p.description, p."userId", NULL::text,
                 COALESCE(p."editDoneAt", p."editStartedAt", p."createdAt"),
                 NULL::integer, NULL::text, p.id
          FROM "ScheduledPost" p WHERE p."editedByUserId" = ${userId}
            AND p."editorState" IN ('IN_PROGRESS', 'DONE')
            AND NOT EXISTS (SELECT 1 FROM "EditRequest" r WHERE r."scheduledPostId" = p.id)
            AND NOT EXISTS (SELECT 1 FROM "EditTask" t WHERE t."scheduledPostId" = p.id)
          UNION ALL
          SELECT t.id, 'legacy', t.status, NULL::text, t."creatorUserId", t."brandId",
                 COALESCE(t."claimedAt", t."createdAt"), NULL::integer, NULL::text, t.id
          FROM "EditTask" t WHERE t."editorUserId" = ${userId}
        )
        SELECT id, source, status, title, "creatorUserId", "orgId", at,
               "earningCents", "earningStatus"
        FROM history ORDER BY at DESC, sort_id DESC
        LIMIT ${PAGE_SIZE} OFFSET ${skip(jobsPage)}
      `,
      tx.editorWithdrawalRequest.findMany({ where: { editorUserId: userId }, orderBy: [{ requestedAt: "desc" }, { id: "desc" }], skip: skip(requestsPage), take: PAGE_SIZE,
        select: { id: true, status: true, amountCents: true, requestedAt: true, settledAt: true, cancelledAt: true, payoutMethod: true, paypalEmailMasked: true } }),
      tx.editorWithdrawalRequest.count({ where: { editorUserId: userId } }),
      tx.editorEarning.groupBy({ by: ["status"], where: { editorUserId: userId }, _sum: { amountCents: true } }),
      tx.$queryRaw<Array<{ count: bigint }>>`
        SELECT (
          (SELECT COUNT(DISTINCT "editRequestId") FROM "EditorEarning" WHERE "editorUserId" = ${userId}) +
          (SELECT COUNT(*) FROM "EditRequest" r WHERE r."editorUserId" = ${userId}
             AND NOT EXISTS (SELECT 1 FROM "EditorEarning" e WHERE e."editRequestId" = r.id
                             AND e."editorUserId" = ${userId}))
        )::bigint AS count
      `,
      tx.scheduledPost.count({ where: { editedByUserId: userId, editorState: { in: ["IN_PROGRESS", "DONE"] },
        plannedEditRequests: { none: {} }, editTask: { is: null } } }),
      tx.editTask.count({ where: { editorUserId: userId } }),
    ]);
    const creatorIds = [...new Set(jobsPageRows.map(row => row.creatorUserId).filter((id): id is string => Boolean(id)))];
    const creators = creatorIds.length ? await tx.user.findMany({
      where: { id: { in: creatorIds } }, select: { id: true, name: true },
    }) : [];
    const creatorNames = new Map(creators.map(creator => [creator.id, creator.name?.trim() || null]));
    const jobs: EditorJobRow[] = jobsPageRows.map(row => ({
      ...row, source: row.source as EditorJobRow["source"], at: row.at.toISOString(),
      creatorName: row.creatorUserId ? creatorNames.get(row.creatorUserId) ?? null : null,
    }));
    const bucket = (status: string) => earningBuckets.find(e => e.status === status)?._sum.amountCents ?? 0;
    const withdrawalRows = await tx.editorWithdrawalRequest.groupBy({ by: ["status"], where: { editorUserId: userId }, _sum: { amountCents: true } });
    const withdrawn = (status: string) => withdrawalRows.find(r => r.status === status)?._sum.amountCents ?? 0;
    const recordedCents = bucket("RECORDED");
    const withdrawalSettledCents = withdrawn("SETTLED");
    const outstandingCents = Math.max(0, recordedCents - withdrawalSettledCents);
    const reservedCents = Math.min(outstandingCents, withdrawn("REQUESTED"));
    const marketplaceJobs = Number(marketplaceCountRows[0]?.count ?? 0);
    const allJobs = marketplaceJobs + orgCount + legacyCount;
    return {
      view: "editor", user,
      totals: { jobsAll: allJobs,
        marketplaceJobs, orgVideos: orgCount, legacyJobs: legacyCount,
        earnedCents: recordedCents + bucket("PAID") + bucket("FAILED"), recordedCents,
        providerPaidCents: bucket("PAID"), failedSendCents: bucket("FAILED"), forfeitedCents: bucket("FORFEITED"),
        withdrawalRequestedCents: withdrawn("REQUESTED"), withdrawalSettledCents,
        withdrawalCancelledCents: withdrawn("CANCELLED"), outstandingCents, reservedCents,
        availableCents: outstandingCents - reservedCents },
      jobs: page(jobs, jobsPage, allJobs),
      withdrawals: page(requests.map(r => ({ id: r.id, status: r.status, amountCents: r.amountCents,
        requestedAt: r.requestedAt.toISOString(), settledAt: iso(r.settledAt), cancelledAt: iso(r.cancelledAt),
        payoutMethod: r.payoutMethod, paypalEmailMasked: r.paypalEmailMasked })), requestsPage, requestsTotal),
      orgPayNote: "Organization videos are tracked separately. Rates can change, and Ripple has no settled cash ledger for this work. A released org claim with no pay entry may not be attributable after its editor assignment is cleared.",
    };
  }, { isolationLevel: "RepeatableRead" });
}
