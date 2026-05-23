/**
 * Niche service — admin-managed taxonomy shared by Popular Creators and
 * Trending Formats. All DB access for the `Niche` model lives here.
 */
import { z } from "zod";
import { prisma } from "@/lib/prisma";

// ─── Zod schemas ────────────────────────────────────────────────────────────

// NOTE: `.trim()` must precede `.min(1)` — Zod runs checks in order, so
// `.min(1).trim()` would let a whitespace-only string pass then trim it to "".
export const createNicheSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(60),
  description: z.string().trim().max(500).optional(),
  sortOrder: z.number().int().min(0).optional(),
});

export const updateNicheSchema = z.object({
  id: z.string().min(1, "id is required"),
  name: z.string().trim().min(1).max(60).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  sortOrder: z.number().int().min(0).optional(),
});

export const deleteNicheSchema = z.object({
  id: z.string().min(1, "id is required"),
});

export type CreateNicheInput = z.infer<typeof createNicheSchema>;
export type UpdateNicheInput = z.infer<typeof updateNicheSchema>;

export interface NicheWithCounts {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  sortOrder: number;
  /**
   * Admin-curated popular-creator rows whose `popularNicheId === niche.id`.
   * Note: this counts the FK relation, so it includes rows where the niche
   * is set even if `isPopular === false`. In practice the service layer
   * always clears `popularNicheId` when toggling `isPopular` off (see
   * `setCreatorPopular`), so the value mirrors "popular creators in this
   * niche" — but the schema does not enforce that invariant.
   */
  popularCreatorCount: number;
  /**
   * Distinct *published* `TrendingFormat` rows tagged to this niche under
   * ANY kind (CURRENT or EXPERIMENTAL). This is the "total usage" count
   * used by the admin panel to gauge how heavily a niche is referenced
   * before renaming or deleting it.
   */
  trendingFormatCount: number;
  /**
   * Distinct *published* `TrendingFormat` rows tagged to this niche with
   * `kind = CURRENT` only. This is the "default browse" count surfaced on
   * the public Inspiration page — experimental hypothesis tags are
   * deliberately excluded so they don't bloat the niche pill badges.
   */
  currentTrendingFormatCount: number;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Build a URL-safe slug from a niche name. */
export function slugifyNiche(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

// ─── Read ───────────────────────────────────────────────────────────────────

/**
 * List all niches ordered by sortOrder then name.
 *
 * Two trending-format counts are returned so callers can pick the right one:
 *
 *   • `trendingFormatCount` (CURRENT + EXPERIMENTAL) — used by the admin
 *     panel as the "total usage" indicator before renaming or deleting a
 *     niche. EXPERIMENTAL tags are real associations the admin authored, so
 *     they must show up here.
 *
 *   • `currentTrendingFormatCount` (CURRENT only) — used by the public
 *     Inspiration page niche pills. The pill number badge is
 *     `popularCreatorCount + currentTrendingFormatCount`. EXPERIMENTAL tags
 *     are admin-side hypothesis tags ("we're testing whether this format
 *     also fits this niche") and must NOT bloat the default pill counts.
 *
 *     Note on visibility (counterfactual B): experimental-niche-tagged
 *     formats are still returned by `listPublishedTrendingFormats(nicheId)`
 *     when their niche pill is clicked — they just don't contribute to the
 *     niche pill's count badge. See
 *     `lib/inspiration/trending-formats.ts:listPublishedTrendingFormats`.
 *
 * Implementation notes:
 *   - The DB-level `where: { format: { isPublished: true } }` skips
 *     unpublished drafts for BOTH counts.
 *   - `new Set(...).size` dedupes — a format tagged for this niche can only
 *     contribute once even if join rows ever duplicated. The unique
 *     constraint `@@unique([formatId, nicheId, kind])` allows at most one
 *     CURRENT row and one EXPERIMENTAL row per (format, niche), so without
 *     deduping `trendingFormatCount` would double-count any format tagged
 *     both ways.
 */
export async function listNiches(): Promise<NicheWithCounts[]> {
  const niches = await prisma.niche.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: {
      _count: {
        select: { popularCreators: true },
      },
      trendingFormatNiches: {
        where: { format: { isPublished: true } },
        select: { formatId: true, kind: true },
      },
    },
  });

  return niches.map((n) => {
    const anyKindIds = new Set(n.trendingFormatNiches.map((t) => t.formatId));
    const currentOnlyIds = new Set(
      n.trendingFormatNiches
        .filter((t) => t.kind === "CURRENT")
        .map((t) => t.formatId),
    );
    return {
      id: n.id,
      name: n.name,
      slug: n.slug,
      description: n.description,
      sortOrder: n.sortOrder,
      popularCreatorCount: n._count.popularCreators,
      trendingFormatCount: anyKindIds.size,
      currentTrendingFormatCount: currentOnlyIds.size,
    };
  });
}

// ─── Write ──────────────────────────────────────────────────────────────────

/**
 * Create a niche. Generates a unique slug from the name, appending a numeric
 * suffix on collision.
 */
export async function createNiche(input: CreateNicheInput) {
  const baseSlug = slugifyNiche(input.name) || "niche";
  let slug = baseSlug;
  let suffix = 1;
  while (await prisma.niche.findUnique({ where: { slug } })) {
    slug = `${baseSlug}-${suffix++}`;
  }

  return prisma.niche.create({
    data: {
      name: input.name,
      slug,
      description: input.description ?? null,
      sortOrder: input.sortOrder ?? 0,
    },
  });
}

/** Update a niche's name, description, or sort order. */
export async function updateNiche(input: UpdateNicheInput) {
  const data: {
    name?: string;
    slug?: string;
    description?: string | null;
    sortOrder?: number;
  } = {};

  if (input.name !== undefined) {
    data.name = input.name;
    const baseSlug = slugifyNiche(input.name) || "niche";
    let slug = baseSlug;
    let suffix = 1;
    while (true) {
      const existing = await prisma.niche.findUnique({ where: { slug } });
      if (!existing || existing.id === input.id) break;
      slug = `${baseSlug}-${suffix++}`;
    }
    data.slug = slug;
  }
  if (input.description !== undefined) data.description = input.description;
  if (input.sortOrder !== undefined) data.sortOrder = input.sortOrder;

  return prisma.niche.update({ where: { id: input.id }, data });
}

/**
 * Delete a niche. Popular-creator links are SetNull, trending-format-niche
 * tags Cascade — both enforced at the DB level.
 */
export async function deleteNiche(id: string): Promise<void> {
  await prisma.niche.delete({ where: { id } });
}
