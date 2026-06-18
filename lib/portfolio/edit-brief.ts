/**
 * Shared "edit the brief + regenerate" logic for portfolios. Used by BOTH the
 * creator magic-link route (PUT /api/portfolio/[id]/brief) and the admin route
 * (PUT /api/admin/portfolio-builder/portfolios/[id]/brief). The worker rebuilds
 * the WHOLE site from the saved brief, so an edit + regenerate is all that's
 * needed — there is no per-section regeneration.
 *
 * Identity (email/slug) is pinned HERE from the stored portfolio — the slug is
 * the live subdomain and must never drift on an edit, and the email owns the
 * magic links. Callers pass the raw edited brief; we overwrite those two.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { collectAssetRefs, type PortfolioFormValues } from "./schema";
import { enqueuePortfolioJob } from "./queue";
import { deleteStorageObject } from "@/lib/storage";

/** Statuses during which an edit / regenerate must be refused. */
export const BUSY_STATUSES = new Set(["PENDING", "GENERATING"]);

/** brand/viewCount are only meaningful for the showcase kinds. */
function showcaseKind(kind: string): boolean {
  return kind === "VIRAL_SCREENSHOT" || kind === "EXAMPLE_VIDEO";
}

/**
 * Build the PortfolioAsset create rows that exactly mirror a brief's assets
 * (the worker downloads files from these rows). Mirrors the submit route.
 */
export function assetCreateRows(
  brief: PortfolioFormValues,
): Prisma.PortfolioAssetCreateWithoutPortfolioInput[] {
  return collectAssetRefs(brief).map(({ kind, ref }, idx) => ({
    kind,
    storagePath: ref.storagePath,
    mimeType: ref.mimeType,
    sizeBytes: ref.sizeBytes,
    caption: ref.caption ?? null,
    brand: showcaseKind(kind) ? (ref.brand ?? null) : null,
    viewCount: showcaseKind(kind) ? (ref.viewCount ?? null) : null,
    // Showcase CATEGORY — same showcase-only gating as brand/viewCount.
    category: showcaseKind(kind) ? (ref.category ?? null) : null,
    sortOrder: idx,
  }));
}

export type SaveBriefResult =
  | { ok: true; queued: boolean; needsApproval: boolean; jobId: string }
  | { ok: false; status: number; error: string };

/**
 * Persist an edited brief (rebuilding the asset rows + cleaning up removed S3
 * objects) and enqueue a regeneration. `unlimited` skips the soft regen cap
 * (admin); otherwise at/over cap the brief is still saved and a NEEDS_APPROVAL
 * job is filed (edits are never lost). Idempotent under a concurrent regen via
 * an in-transaction status re-check.
 */
export async function saveBriefAndRegenerate(opts: {
  portfolioId: string;
  brief: PortfolioFormValues;
  feedback: string | null;
  unlimited: boolean;
}): Promise<SaveBriefResult> {
  const { portfolioId, feedback, unlimited } = opts;

  const portfolio = await prisma.portfolio.findUnique({
    where: { id: portfolioId },
    include: { assets: { select: { storagePath: true } } },
  });
  if (!portfolio || portfolio.status === "DELETED") {
    return { ok: false, status: 404, error: "Not found" };
  }
  if (BUSY_STATUSES.has(portfolio.status)) {
    return { ok: false, status: 409, error: "A generation is already in progress" };
  }

  // Pin identity from the stored portfolio (slug = live subdomain; email owns
  // the magic links) — never trust the client's email/slug on an edit.
  const brief: PortfolioFormValues = {
    ...opts.brief,
    email: portfolio.email,
    preferredSlug: portfolio.slug,
  };

  // S3 objects to clean up after commit: assets present before, gone now.
  const newPaths = new Set(collectAssetRefs(brief).map((a) => a.ref.storagePath));
  const removedPaths = portfolio.assets
    .map((a) => a.storagePath)
    .filter((p) => !newPaths.has(p));

  const overCap = !unlimited && portfolio.regenerationCount >= portfolio.regenLimit;

  let jobId: string;
  try {
    jobId = await prisma.$transaction(async (tx) => {
      const fresh = await tx.portfolio.findUnique({
        where: { id: portfolioId },
        select: { status: true },
      });
      if (!fresh || BUSY_STATUSES.has(fresh.status)) throw new Error("BUSY");

      await tx.portfolioAsset.deleteMany({ where: { portfolioId } });
      await tx.portfolio.update({
        where: { id: portfolioId },
        data: {
          formData: brief as unknown as Prisma.InputJsonValue,
          briefVersion: { increment: 1 },
          ...(overCap
            ? {}
            : { regenerationCount: { increment: 1 }, status: "GENERATING" }),
          assets: { create: assetCreateRows(brief) },
        },
      });
      const job = await tx.portfolioJob.create({
        data: {
          portfolioId,
          type: "REGENERATION",
          status: overCap ? "NEEDS_APPROVAL" : "QUEUED",
          feedback,
        },
      });
      return job.id;
    });
  } catch (err) {
    if (err instanceof Error && err.message === "BUSY") {
      return { ok: false, status: 409, error: "A generation is already in progress" };
    }
    console.error("[portfolio/edit-brief] persist failed:", err);
    return { ok: false, status: 500, error: "Could not save your changes. Please try again." };
  }

  await Promise.all(
    removedPaths.map((p) =>
      deleteStorageObject(p).catch((e) =>
        console.error(`[portfolio/edit-brief] failed to delete ${p}:`, e),
      ),
    ),
  );

  if (overCap) {
    return { ok: true, queued: false, needsApproval: true, jobId };
  }

  try {
    const bullJobId = await enqueuePortfolioJob({
      portfolioId,
      jobId,
      type: "REGENERATION",
    });
    await prisma.portfolioJob.update({
      where: { id: jobId },
      data: { bullJobId },
    });
  } catch (err) {
    console.error("[portfolio/edit-brief] enqueue failed:", err);
    return { ok: false, status: 500, error: "Saved, but could not start the rebuild. Please try again." };
  }

  return { ok: true, queued: true, needsApproval: false, jobId };
}
