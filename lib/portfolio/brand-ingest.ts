/**
 * Auto-ingest of creator-submitted brands into the brand-logo library.
 *
 * When a creator submits the portfolio form with a CUSTOM brand logo (a brand
 * that isn't an `brandId` match against the admin library), we create a
 * `PortfolioBrand` row tagged `USER_SUBMITTED` / `PENDING`. This:
 *   - tracks every brand creators actually work with, and
 *   - grows the library over time — the admin reviews / approves / dedupes
 *     these from the Portfolio Builder dashboard.
 *
 * USER_SUBMITTED rows are created `active: false` so they never appear in the
 * public creator form until an admin approves them. Ingest is best-effort —
 * a failure here must never block portfolio submission.
 */
import type { PortfolioBrandRef } from "@/lib/portfolio/schema";
import { prisma } from "@/lib/prisma";
import { normalizeSlug } from "@/lib/portfolio/slug";

/**
 * Ingest any custom-logo brands from a submitted form into the library as
 * `USER_SUBMITTED` rows. Skips brands already in the library (by `brandId`,
 * or by a case-insensitive name match). Idempotent and best-effort.
 *
 * @returns the number of new library rows created.
 */
export async function ingestSubmittedBrands(params: {
  brands: PortfolioBrandRef[];
  portfolioId: string;
}): Promise<number> {
  const { brands, portfolioId } = params;

  // Only brands the creator uploaded a logo for and did NOT match to the
  // admin library are candidates for ingest.
  const candidates = brands.filter(
    (b) => !b.brandId && b.customLogo?.storagePath && b.name.trim(),
  );
  if (candidates.length === 0) return 0;

  let created = 0;
  for (const brand of candidates) {
    const name = brand.name.trim();
    const slug = normalizeSlug(name);
    if (!slug) continue;

    try {
      // Skip if a brand with this name/slug is already tracked.
      const existing = await prisma.portfolioBrand.findFirst({
        where: {
          OR: [
            { name: { equals: name, mode: "insensitive" } },
            { slug },
          ],
        },
        select: { id: true },
      });
      if (existing) continue;

      await prisma.portfolioBrand.create({
        data: {
          name,
          slug,
          logoPath: brand.customLogo!.storagePath,
          websiteUrl: brand.websiteUrl ?? null,
          // Hidden from the public form until an admin approves it.
          active: false,
          source: "USER_SUBMITTED",
          status: "PENDING",
          submittedByPortfolioId: portfolioId,
        },
      });
      created += 1;
    } catch (err) {
      // Unique-constraint race or any other failure — never block submission.
      console.warn(
        `[brand-ingest] skipped "${name}" for ${portfolioId}:`,
        err,
      );
    }
  }
  return created;
}
