/**
 * GET /api/brand/escrow/ledger?cursor=
 *
 * Paginated EscrowLedgerEntry history for the brand's account, newest first
 * (spec §4.1/§4.2 "Ledger table"). Contract matches
 * components/brand/EscrowTypes.ts's `EscrowLedgerPage`/`EscrowLedgerEntryRow`
 * (feat/escrow-balance-ui's build-time source of truth) exactly.
 *
 * Same 404-when-not-enabled gate as GET /api/brand/escrow.
 *
 * Reconciliation note (flagged, not silently patched): U1 round-2 (H1) added
 * `PAYOUT_REVERSAL` to `EscrowEntryType`, but EscrowTypes.ts's union predates
 * that addition and doesn't include it — a PAYOUT_REVERSAL row (a reopened/
 * un-consumed payout leg) will serialize with a `type` the current UI's
 * `ESCROW_ENTRY_TYPE_LABEL` lookup has no entry for. This route reports every
 * ledger row truthfully regardless (a paginated financial history must never
 * hide entries to match a client's type union) — the UI-side label gap is
 * U5's follow-up, not something to paper over here.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { blockIfCommunityOrg } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { getEscrowAccountByBrandId } from "@/lib/escrow/account";

const PAGE_SIZE = 50;

export async function GET(req: NextRequest) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const communityBlocked = await blockIfCommunityOrg(brandId);
  if (communityBlocked) return communityBlocked;

  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { escrowEnabled: true },
  });
  if (!brand?.escrowEnabled) {
    return NextResponse.json({ error: "Escrow is not enabled for this brand yet." }, { status: 404 });
  }

  const account = await getEscrowAccountByBrandId(brandId);
  if (!account) {
    return NextResponse.json({ entries: [], nextCursor: null });
  }

  const cursor = req.nextUrl.searchParams.get("cursor");

  const rows = await prisma.escrowLedgerEntry.findMany({
    where: { escrowAccountId: account.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: PAGE_SIZE + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });

  const hasMore = rows.length > PAGE_SIZE;
  const page = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const nextCursor = hasMore ? page[page.length - 1]!.id : null;

  return NextResponse.json({
    entries: page.map((e) => ({
      id: e.id,
      type: e.type,
      amountCents: e.amountCents,
      balanceAfterCents: e.balanceAfterCents,
      currency: e.currency,
      memo: e.memo,
      refType: e.refType,
      refId: e.refId,
      createdAt: e.createdAt.toISOString(),
    })),
    nextCursor,
  });
}
