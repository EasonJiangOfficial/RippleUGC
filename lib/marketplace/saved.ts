/**
 * Creator Marketplace — brand shortlist (SavedCreator) repository (server-only).
 *
 * A brand org shortlists creators it wants to remember. The persisted edge is
 * `SavedCreator` (brandId → creatorId, unique per pair). Everything is keyed on
 * the creator's PUBLIC `slug` at the boundary — the internal creator user id
 * never crosses the API surface — and resolved to a creatorId here via
 * {@link resolveCreatorIdBySlug} (the same role=CREATOR + not-hidden visibility
 * rule the public directory + profile enforce, so a brand can never shortlist a
 * private / non-creator id).
 *
 * Repository pattern, immutable, idempotent: saving an already-saved creator is
 * a no-op success (upsert), and un-saving a creator that isn't saved is a no-op
 * success (deleteMany). The shortlist VIEW reuses the directory's card builder
 * so the UI renders the SAME `MarketplaceDirectoryCard` it already knows; a
 * creator who has since gone private (no longer visible) is silently omitted.
 */
import { prisma } from "@/lib/prisma";
import { resolveCreatorIdBySlug } from "./slug";
import { buildDirectoryCardsByUserId } from "./directory";
import type { MarketplaceDirectoryCard } from "./types";

/** The discriminated result of a save/unsave mutation. */
export type SavedMutationResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

/**
 * Shortlist a creator (by public slug) for a brand. Resolves the slug to the
 * creator's user id (404 when it doesn't resolve to a visible creator), rejects
 * saving yourself (400), then UPSERTs the `SavedCreator` row so a double-save is
 * an idempotent no-op success.
 */
export async function saveCreator(
  brandId: string,
  slug: string,
): Promise<SavedMutationResult> {
  const creatorId = await resolveCreatorIdBySlug(slug);
  if (!creatorId) {
    return { ok: false, status: 404, error: "Creator not found." };
  }
  if (creatorId === brandId) {
    return { ok: false, status: 400, error: "You cannot save yourself." };
  }

  // Idempotent: the @@unique([brandId, creatorId]) makes a repeat save a no-op.
  await prisma.savedCreator.upsert({
    where: { brandId_creatorId: { brandId, creatorId } },
    create: { brandId, creatorId },
    update: {},
  });
  return { ok: true };
}

/**
 * Remove a creator (by public slug) from a brand's shortlist. Resolves the slug
 * to a creatorId (404 when it doesn't resolve), then deletes the row if present.
 * Idempotent: deleting a non-existent row is a success (deleteMany never throws
 * on a zero-row match).
 */
export async function unsaveCreator(
  brandId: string,
  slug: string,
): Promise<SavedMutationResult> {
  const creatorId = await resolveCreatorIdBySlug(slug);
  if (!creatorId) {
    return { ok: false, status: 404, error: "Creator not found." };
  }

  await prisma.savedCreator.deleteMany({ where: { brandId, creatorId } });
  return { ok: true };
}

/** A saved edge — the creatorId + when the brand shortlisted them. */
interface SavedEdge {
  creatorId: string;
  createdAt: Date;
}

/** The brand's saved creatorIds, most-recently-saved first. */
async function loadSavedEdges(brandId: string): Promise<SavedEdge[]> {
  return (await prisma.savedCreator.findMany({
    where: { brandId },
    select: { creatorId: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  })) as unknown as SavedEdge[];
}

/**
 * The brand's shortlist as ranked, public-safe directory cards (the SAME shape
 * the public directory renders), ordered most-recently-saved first. A saved
 * creator who has since gone private / unpublished (no longer resolved by
 * {@link buildDirectoryCardsByUserId}) is silently omitted, so a stale shortlist
 * row never leaks a now-hidden creator.
 */
export async function listSavedCreators(
  brandId: string,
): Promise<MarketplaceDirectoryCard[]> {
  const edges = await loadSavedEdges(brandId);
  if (edges.length === 0) return [];

  const cardsByUserId = await buildDirectoryCardsByUserId(
    edges.map((e) => e.creatorId),
  );

  // Preserve the saved-order (createdAt desc); drop creators no longer visible.
  const out: MarketplaceDirectoryCard[] = [];
  for (const edge of edges) {
    const card = cardsByUserId.get(edge.creatorId);
    if (card) out.push(card);
  }
  return out;
}

/**
 * The set of public slugs this brand has saved — for hydrating the directory's
 * Save toggle (which cards already show as "Saved"). Built from the SAME card
 * builder so the slug matches exactly what the directory renders (lazy slug
 * generation included); a saved-but-now-hidden creator contributes no slug.
 */
export async function getSavedCreatorSlugs(
  brandId: string,
): Promise<string[]> {
  const edges = await loadSavedEdges(brandId);
  if (edges.length === 0) return [];

  const cardsByUserId = await buildDirectoryCardsByUserId(
    edges.map((e) => e.creatorId),
  );

  const out: string[] = [];
  for (const edge of edges) {
    const card = cardsByUserId.get(edge.creatorId);
    if (card) out.push(card.slug);
  }
  return out;
}
