/**
 * GET   /api/admin/escrow/[brandId] — per-brand drill-in: account tri-bucket
 *       + a paginated ledger for that brand (spec §4.4), plus (U6
 *       fast-follow, H12) this brand's own PENDING adjustment/unfreeze
 *       proposals and any OPEN brand-debt rows, so the drill-in doesn't need
 *       a second round trip to explain "why is Unfreeze disabled" or "what
 *       happened to my adjustment".
 * PATCH /api/admin/escrow/[brandId] — flip `User.escrowEnabled` (spec §6/D3
 *       — the rollout lever). Never touches balances; a pure boolean flag
 *       write, entirely separate from the ledger.
 *
 * Admin-only.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { serializeEscrowAccountForJsonOrNull } from "@/lib/escrow/serialize";
import { isProposalExpired } from "@/lib/escrow/proposal";

const MAX_LEDGER_LIMIT = 200;
const DEFAULT_LEDGER_LIMIT = 50;

type Params = { params: Promise<{ brandId: string }> };

async function getHandler(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const guard = await requireAdmin("page:escrow");
  if (guard.error) return guard.error;

  const { brandId } = await params;

  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: {
      id: true,
      email: true,
      brandName: true,
      role: true,
      escrowEnabled: true,
      createdAt: true,
    },
  });
  if (!brand || brand.role !== "BRAND") {
    return NextResponse.json({ error: "Brand not found." }, { status: 404 });
  }

  const account = await prisma.escrowAccount.findUnique({
    where: { brandId },
  });

  const { searchParams } = new URL(req.url);
  const limit = Math.min(
    Math.max(
      parseInt(searchParams.get("limit") ?? `${DEFAULT_LEDGER_LIMIT}`, 10) ||
        DEFAULT_LEDGER_LIMIT,
      1,
    ),
    MAX_LEDGER_LIMIT,
  );
  const offset = Math.max(parseInt(searchParams.get("offset") ?? "0", 10) || 0, 0);

  let ledgerRows: Awaited<ReturnType<typeof prisma.escrowLedgerEntry.findMany>> = [];
  let ledgerTotal = 0;
  let proposals: Awaited<ReturnType<typeof prisma.escrowAdjustmentProposal.findMany>> = [];
  let openDebts: Awaited<ReturnType<typeof prisma.escrowBrandDebt.findMany>> = [];
  if (account) {
    [ledgerRows, ledgerTotal, proposals, openDebts] = await Promise.all([
      prisma.escrowLedgerEntry.findMany({
        where: { escrowAccountId: account.id },
        orderBy: { createdAt: "desc" },
        take: limit,
        skip: offset,
      }),
      prisma.escrowLedgerEntry.count({ where: { escrowAccountId: account.id } }),
      prisma.escrowAdjustmentProposal.findMany({
        where: { escrowAccountId: account.id, status: "PENDING" },
        orderBy: { createdAt: "asc" },
      }),
      prisma.escrowBrandDebt.findMany({
        where: { escrowAccountId: account.id, status: "OPEN" },
        orderBy: { createdAt: "asc" },
      }),
    ]);
  }

  // Resolve proposer display names in one extra query (admin users, not
  // brand rows — brandName will be null for them, `?? email` covers it).
  const proposerIds = [...new Set(proposals.map((p) => p.proposedByUserId))];
  const proposers = proposerIds.length
    ? await prisma.user.findMany({
        where: { id: { in: proposerIds } },
        select: { id: true, brandName: true, email: true },
      })
    : [];
  const proposerNameById = new Map(proposers.map((u) => [u.id, u.brandName ?? u.email]));

  return NextResponse.json({
    brand: {
      id: brand.id,
      email: brand.email,
      brandName: brand.brandName ?? brand.email,
      escrowEnabled: brand.escrowEnabled,
      createdAt: brand.createdAt,
    },
    account: serializeEscrowAccountForJsonOrNull(account),
    ledger: { rows: ledgerRows, total: ledgerTotal, limit, offset },
    proposals: proposals.map((p) => ({
      ...p,
      proposedByName: proposerNameById.get(p.proposedByUserId) ?? p.proposedByUserId,
      expired: isProposalExpired(p),
    })),
    openDebts,
  });
}

export const GET = routeHandler("admin/escrow/[brandId] GET", getHandler);

const patchSchema = z.object({
  escrowEnabled: z.boolean(),
});

async function patchHandler(req: NextRequest, { params }: Params): Promise<NextResponse> {
  // ⚠️ `escrow.adjust`, NOT `page:escrow`. Turning escrow OFF for a brand
  // disables the whole hold-and-release money control for that account; it is
  // a write on the money rail, not a read of it. The GET above keeps
  // `page:escrow` — looking is the read grant, changing is not.
  const guard = await requireAdmin("escrow.adjust");
  if (guard.error) return guard.error;

  const { brandId } = await params;

  const body = await parseJsonBody(req);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "escrowEnabled (boolean) is required." },
      { status: 400 },
    );
  }

  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { id: true, role: true },
  });
  if (!brand || brand.role !== "BRAND") {
    return NextResponse.json({ error: "Brand not found." }, { status: 404 });
  }

  const updated = await prisma.user.update({
    where: { id: brandId },
    data: { escrowEnabled: parsed.data.escrowEnabled },
    select: { id: true, escrowEnabled: true },
  });

  return NextResponse.json(updated);
}

export const PATCH = routeHandler("admin/escrow/[brandId] PATCH", patchHandler);
