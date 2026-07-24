/**
 * POST /api/admin/escrow/[brandId]/freeze — U6 fast-follow (H12): halt all
 * further non-ADJUSTMENT activity on a brand's escrow account. Single-admin
 * (no second-approver gate) — freezing is the SAFE direction, it can only
 * ever reduce risk, so there's no abuse surface a second admin needs to
 * catch. Idempotent, mirroring `freezeEscrowAccountInTx`'s own contract:
 * freezing an already-FROZEN account is a no-op 200, not an error.
 *
 * Admin-only.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import { getEscrowAccountByBrandId, freezeEscrowAccount } from "@/lib/escrow/account";
import { serializeEscrowAccountForJson } from "@/lib/escrow/serialize";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

type Params = { params: Promise<{ brandId: string }> };

const freezeSchema = z.object({
  reason: z.string().trim().min(1, "reason is required").max(2000),
});

async function postHandler(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (guard.error) return guard.error;
  const adminUserId = guard.userId!;

  const { brandId } = await params;

  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { id: true, role: true },
  });
  if (!brand || brand.role !== "BRAND") {
    return NextResponse.json({ error: "Brand not found." }, { status: 404 });
  }

  const body = await parseJsonBody(req);
  const parsed = freezeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request body." },
      { status: 400 },
    );
  }

  const existingAccount = await getEscrowAccountByBrandId(brandId);
  if (!existingAccount) {
    return NextResponse.json(
      { error: "No escrow account exists for this brand yet." },
      { status: 404 },
    );
  }

  const wasAlreadyFrozen = existingAccount.status === "FROZEN";
  const account = await freezeEscrowAccount({
    escrowAccountId: existingAccount.id,
    reason: parsed.data.reason,
    createdById: adminUserId,
  });

  if (!wasAlreadyFrozen) {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.API_ADMIN_ESCROW_FREEZE,
      code: ALERT_CODES.ESCROW_ACCOUNT_FREEZE_TOGGLED,
      message: `Escrow account FROZEN: brand ${brandId} — "${parsed.data.reason}"`,
      context: { adminUserId, brandId, reason: parsed.data.reason, action: "FREEZE" },
      entityType: "escrowAccount",
      entityId: account.id,
    });
  }

  return NextResponse.json({ account: serializeEscrowAccountForJson(account) });
}

export const POST = withJsonErrorBoundary("admin/escrow/[brandId]/freeze POST", postHandler);
