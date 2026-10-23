/**
 * GET /api/admin/invoices/prefill?brandId=… — prefill values for the invoice
 * create form: current seat count (BrandMembership rows) and the site-wide
 * per-seat price. Every value is admin-overridable on the actual create.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { toNum } from "@/lib/money";

export async function GET(req: NextRequest) {
  const auth = await requireAdmin("page:invoices");
  if (auth.error) return auth.error;

  const { searchParams } = new URL(req.url);
  const brandId = searchParams.get("brandId");
  if (!brandId) {
    return NextResponse.json({ error: "brandId is required" }, { status: 400 });
  }

  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { id: true, role: true, brandName: true, email: true },
  });
  if (!brand || brand.role !== "BRAND") {
    return NextResponse.json({ error: "Brand not found" }, { status: 404 });
  }

  const [seats, settings] = await Promise.all([
    prisma.brandMembership.count({ where: { brandId } }),
    prisma.siteSettings.findUnique({
      where: { id: "default" },
      select: { brandSeatPriceUsd: true },
    }),
  ]);

  return NextResponse.json({
    brandId: brand.id,
    brandName: brand.brandName ?? brand.email,
    billToEmail: brand.email,
    seats,
    perSeat: toNum(settings?.brandSeatPriceUsd),
  });
}
