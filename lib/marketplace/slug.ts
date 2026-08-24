/**
 * Per-creator public marketplace slug (server-only).
 *
 * Every CREATOR-role user is listed in the marketplace by default and reachable
 * at /portfolio/<marketplaceSlug>. This module generates a stable, unique,
 * URL-safe slug from the creator's name (or email local-part), collision-safe
 * against the existing `User.marketplaceSlug` values and the reserved set.
 *
 * Used by: the registration flow (new creators), the backfill script (existing
 * creators), and lazily by the profile/directory layer for any creator that
 * somehow still lacks one.
 */
import { prisma } from "@/lib/prisma";
import { RESERVED_SLUGS } from "@/lib/portfolio/schema";

/** Slugify a display name / handle into a URL-safe root (no uniqueness). */
export function slugifyName(input: string): string {
  const s = input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // strip combining diacritical marks
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return s.length >= 1 ? s : "creator";
}

async function isSlugTaken(slug: string, exceptUserId?: string): Promise<boolean> {
  if (RESERVED_SLUGS.has(slug)) return true;
  const existing = await prisma.user.findUnique({
    where: { marketplaceSlug: slug },
    select: { id: true },
  });
  if (existing != null && existing.id !== exceptUserId) return true;

  // A live /portfolio/[slug] may still resolve via a listed Portfolio.slug
  // even when no User.marketplaceSlug matches. Treat those as taken too.
  const portfolio = await prisma.portfolio.findFirst({
    where: {
      slug,
      status: { not: "DELETED" },
      ...(exceptUserId ? { NOT: { userId: exceptUserId } } : {}),
    },
    select: { id: true },
  });
  return portfolio != null;
}

/**
 * Resolve a unique slug from `base`: the slugified root, else root-2, root-3…,
 * else a short random suffix. `exceptUserId` lets a user keep its own slug.
 */
export async function generateUniqueMarketplaceSlug(
  base: string,
  exceptUserId?: string,
): Promise<string> {
  const root = slugifyName(base);
  if (!(await isSlugTaken(root, exceptUserId))) return root;
  for (let n = 2; n <= 99; n++) {
    const candidate = `${root}-${n}`;
    if (!(await isSlugTaken(candidate, exceptUserId))) return candidate;
  }
  for (let i = 0; i < 10; i++) {
    const candidate = `${root}-${Math.random().toString(36).slice(2, 7)}`;
    if (!(await isSlugTaken(candidate, exceptUserId))) return candidate;
  }
  throw new Error("Could not generate a unique marketplace slug");
}

/**
 * Resolve a public marketplace `slug` to the creator's User id, applying the
 * SAME visibility rule the public directory + profile use (role=CREATOR and NOT
 * marketplaceHidden). Mirrors the resolution order in
 * `lib/marketplace/profile.ts#resolveCreatorBySlug`:
 *   1. By `User.marketplaceSlug` — the canonical public identifier.
 *   2. Fall back to a LISTED `Portfolio.slug` (legacy links), re-guarding the
 *      owner is still a non-hidden creator.
 * Returns null when nothing resolves (missing / hidden / not a creator) — the
 * shortlist treats that as a 404, so a brand can never shortlist a private id.
 */
export async function resolveCreatorIdBySlug(
  slug: string,
): Promise<string | null> {
  const user = await prisma.user.findFirst({
    where: { marketplaceSlug: slug, role: "CREATOR", marketplaceHidden: false },
    select: { id: true },
  });
  if (user) return user.id;

  const portfolio = await prisma.portfolio.findFirst({
    where: {
      slug,
      marketplaceListed: true,
      status: { not: "DELETED" },
      user: { is: { role: "CREATOR", marketplaceHidden: false } },
    },
    select: { userId: true },
  });
  return portfolio?.userId ?? null;
}

/**
 * Return the creator's marketplace slug, generating + persisting one if missing.
 * Returns null when the user doesn't exist. Handles a unique-violation race by
 * regenerating once.
 */
export async function getOrCreateMarketplaceSlug(
  userId: string,
): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { marketplaceSlug: true, name: true, email: true },
  });
  if (!user) return null;
  if (user.marketplaceSlug) return user.marketplaceSlug;

  const base = user.name?.trim() || user.email.split("@")[0] || "creator";
  let slug = await generateUniqueMarketplaceSlug(base, userId);
  try {
    await prisma.user.update({ where: { id: userId }, data: { marketplaceSlug: slug } });
  } catch {
    // Unique-violation race — someone grabbed it between check and write.
    slug = await generateUniqueMarketplaceSlug(base, userId);
    await prisma.user.update({ where: { id: userId }, data: { marketplaceSlug: slug } });
  }
  return slug;
}
