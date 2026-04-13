import { prisma } from "@/lib/prisma";
import { createId } from "@paralleldrive/cuid2";

/**
 * Get or create the brand's single UGC-program Campaign record.
 * Each brand has exactly one ongoing campaign.
 */
export async function getOrCreateBrandCampaign(brandId: string) {
  // Try existing — prefer the one where this brand is both owner and brand
  const existing = await prisma.campaign.findFirst({
    where: { brandId, userId: brandId },
    orderBy: { createdAt: "asc" },
  });
  if (existing) return existing;

  // Fallback: any campaign where brandId matches (brand created but userId differs)
  const brandLinked = await prisma.campaign.findFirst({
    where: { brandId },
    orderBy: { createdAt: "asc" },
  });
  if (brandLinked) return brandLinked;

  // Fetch brand info for naming
  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { brandName: true, brandColors: true, name: true },
  });

  const colors = (brand?.brandColors as { primary?: string } | null) ?? null;
  const primaryColor = colors?.primary ?? "#3B82F6";
  const brandLabel = brand?.brandName ?? brand?.name ?? "Brand";

  return prisma.campaign.create({
    data: {
      userId: brandId, // brand is both "owner" and "brand"
      brandId,
      name: `${brandLabel} UGC Program`,
      description: "Ongoing UGC creator program",
      color: primaryColor,
      inviteCode: createId().slice(0, 8).toUpperCase(),
    },
  });
}
