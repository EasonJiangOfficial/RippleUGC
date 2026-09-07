import { NextResponse } from "next/server";
import { requireAdminAny } from "@/lib/admin-auth";
import type { AdminGrant } from "@/lib/admin/surfaces";

/** SHARED ROUTE — the Settings tab's billing card AND the Invoices tab read it. */
const BRAND_BILLING_GRANTS: readonly AdminGrant[] = ["page:settings", "page:invoices"];
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";

/**
 * GET /api/admin/brand-billing — list all brands with billing info
 */
export async function GET() {
  const { error } = await requireAdminAny(BRAND_BILLING_GRANTS);
  if (error) return error;

  const brands = await prisma.user.findMany({
    where: { role: "BRAND" },
    select: {
      id: true,
      email: true,
      brandName: true,
      stripeCustomerId: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });

  const brandsWithSeats = await Promise.all(
    brands.map(async (brand) => {
      const seatCount = await prisma.brandMembership.count({
        where: { brandId: brand.id },
      });

      return {
        id: brand.id,
        email: brand.email,
        brandName: brand.brandName,
        stripeCustomerId: brand.stripeCustomerId,
        seatCount,
        createdAt: brand.createdAt.toISOString(),
      };
    }),
  );

  const settings = await prisma.siteSettings.findUnique({
    where: { id: "default" },
    select: { brandSeatPriceUsd: true, brandCalendlyUrl: true },
  });

  return NextResponse.json({
    brands: brandsWithSeats,
    brandSeatPriceUsd: toNum(settings?.brandSeatPriceUsd),
    brandCalendlyUrl: settings?.brandCalendlyUrl ?? null,
  });
}
