/**
 * Slug allocation for portfolio subdomains.
 *
 * The form proposes `preferredSlug`; this resolves collisions by appending a
 * numeric suffix, and re-applies the reserved-word filter server-side so a
 * crafted request can never claim `admin`, `api`, etc.
 */
import { randomBytes } from "crypto";
import { prisma } from "@/lib/prisma";
import { RESERVED_SLUGS, slugSchema } from "@/lib/portfolio/schema";

/** A short, unguessable, slug-safe random suffix (lowercase a-z0-9). */
export function randomSlugSuffix(len = 6): string {
  return randomBytes(16)
    .toString("base64")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase()
    .slice(0, len)
    .padEnd(len, "0");
}

/** Normalize an arbitrary string into a candidate slug. */
export function normalizeSlug(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 40);
}

/**
 * Allocate a unique, valid slug starting from `preferred`. Falls back to a
 * normalized form and appends `-2`, `-3`, … on collision. Throws if no slug
 * can be derived (e.g. empty/all-reserved input).
 */
export async function allocateSlug(preferred: string): Promise<string> {
  const normalized = normalizeSlug(preferred);

  // Validate the base; if invalid, fall back to a generic stem.
  let base = normalized;
  const parsed = slugSchema.safeParse(normalized);
  if (!parsed.success || RESERVED_SLUGS.has(normalized)) {
    base = `creator-${normalizeSlug(preferred).slice(0, 24) || "ugc"}`;
    base = normalizeSlug(base) || "creator";
  } else {
    base = parsed.data;
  }

  // Ensure minimum length.
  if (base.length < 3) base = `${base}-ugc`;

  for (let attempt = 0; attempt < 200; attempt += 1) {
    const candidate =
      attempt === 0 ? base : `${base}-${attempt + 1}`.slice(0, 40);
    if (RESERVED_SLUGS.has(candidate)) continue;
    const existing = await prisma.portfolio.findUnique({
      where: { slug: candidate },
      select: { id: true },
    });
    if (!existing) return candidate;
  }

  // Extremely unlikely — fall back to a cryptographically random suffix.
  return `${base.slice(0, 33)}-${randomSlugSuffix()}`;
}
