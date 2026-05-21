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
  popularCreatorCount: number;
  trendingFormatCount: number;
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
 * `trendingFormatCount` is the number of distinct *published* formats tagged
 * with the niche (deduplicated across the CURRENT / EXPERIMENTAL kinds) — the
 * raw `trendingFormatNiches` join-row count would double-count a format tagged
 * both ways and include unpublished drafts.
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
        select: { formatId: true },
      },
    },
  });

  return niches.map((n) => ({
    id: n.id,
    name: n.name,
    slug: n.slug,
    description: n.description,
    sortOrder: n.sortOrder,
    popularCreatorCount: n._count.popularCreators,
    trendingFormatCount: new Set(
      n.trendingFormatNiches.map((t) => t.formatId),
    ).size,
  }));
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
