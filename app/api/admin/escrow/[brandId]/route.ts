/**
 * GET   /api/admin/escrow/[brandId] — per-brand drill-in: account tri-bucket
 *       + a paginated ledger for that brand (spec §4.4).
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
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";

const MAX_LEDGER_LIMIT = 200;
const DEFAULT_LEDGER_LIMIT = 50;

type Params = { params: Promise<{ brandId: string }> };

async function getHandler(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const guard = await requireAdmin();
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
  if (account) {
    [ledgerRows, ledgerTotal] = await Promise.all([
      prisma.escrowLedgerEntry.findMany({
        where: { escrowAccountId: account.id },
        orderBy: { createdAt: "desc" },
        take: limit,
        skip: offset,
      }),
      prisma.escrowLedgerEntry.count({ where: { escrowAccountId: account.id } }),
    ]);
  }

  return NextResponse.json({
    brand: {
      id: brand.id,
      email: brand.email,
      brandName: brand.brandName ?? brand.email,
      escrowEnabled: brand.escrowEnabled,
      createdAt: brand.createdAt,
    },
    account,
    ledger: { rows: ledgerRows, total: ledgerTotal, limit, offset },
  });
}

export const GET = withJsonErrorBoundary("admin/escrow/[brandId] GET", getHandler);

const patchSchema = z.object({
  escrowEnabled: z.boolean(),
});

async function patchHandler(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const guard = await requireAdmin();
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

export const PATCH = withJsonErrorBoundary("admin/escrow/[brandId] PATCH", patchHandler);
