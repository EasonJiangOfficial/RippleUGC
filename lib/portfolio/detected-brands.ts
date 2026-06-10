/**
 * Brand auto-detection for the portfolio form.
 *
 * "The brands a creator works with" = the union of:
 *   1. brand-sponsored campaigns the creator's connected accounts belong to
 *      (`ConnectedAccount.campaign.brandId` → brand User), and
 *   2. explicit `BrandMembership` rows (creator joined the brand).
 *
 * Server-only (prisma). Shared by:
 *   - `GET  /api/portfolio/connected/brands`     (the form's detection list)
 *   - `POST /api/portfolio/connected/brand-logo` (re-verifies the
 *     creator↔brand relationship before copying the brand's logo, so an
 *     arbitrary brand id can never be used to lift a logo).
 */
import { prisma } from "@/lib/prisma";

export interface DetectedBrandRecord {
  /** Brand account's User id — stable key for the logo-copy round trip. */
  brandUserId: string;
  /** Display name. Brands without a usable name are dropped. */
  name: string;
  /** S3 storage path of the brand's uploaded logo, or null. */
  brandLogo: string | null;
}

/**
 * Detect the brands `userId` works with, deduped by brand account.
 * Brands with no `brandName` are skipped — a nameless entry can neither be
 * displayed on the form nor rendered on the portfolio.
 */
export async function detectCreatorBrands(
  userId: string,
): Promise<DetectedBrandRecord[]> {
  const brandSelect = {
    select: { id: true, brandName: true, brandLogo: true },
  } as const;

  const [memberships, accounts] = await Promise.all([
    prisma.brandMembership.findMany({
      where: { creatorId: userId },
      select: { brand: brandSelect },
    }),
    prisma.connectedAccount.findMany({
      where: {
        userId,
        disconnectedAt: null,
        campaign: { brandId: { not: null } },
      },
      select: { campaign: { select: { brand: brandSelect } } },
    }),
  ]);

  const seen = new Map<string, DetectedBrandRecord>();
  const candidates = [
    ...memberships.map((m) => m.brand),
    ...accounts.map((a) => a.campaign?.brand ?? null),
  ];
  for (const brand of candidates) {
    if (!brand || seen.has(brand.id)) continue;
    const name = brand.brandName?.trim();
    if (!name) continue;
    seen.set(brand.id, {
      brandUserId: brand.id,
      name,
      brandLogo: brand.brandLogo ?? null,
    });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}
