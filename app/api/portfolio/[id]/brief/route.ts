/**
 * Portfolio brief — fetch + save-and-regenerate (creator self-serve edit).
 *
 *   GET  /api/portfolio/[id]/brief?token=<raw>   → the full editable brief
 *   PUT  /api/portfolio/[id]/brief?token=<raw>   → save edits + regenerate
 *
 * Both are public, no-auth, authorized SOLELY by a MANAGE magic-link token
 * (the same link that authorizes regenerate/checkout). A STATUS-only link is
 * rejected — the brief carries the creator's full form data, which the
 * sanitized status view deliberately omits.
 *
 * This is what lets a creator "go back" after their portfolio is built: change
 * settings, swap brands, add/remove example videos and screenshots, then
 * regenerate. The generation worker rebuilds the WHOLE site from the saved
 * brief (`buildBrief` reads `portfolio.formData` + the `PortfolioAsset` rows
 * fresh at job time), so an edit + regenerate is all that's needed — there is
 * no per-section regeneration.
 *
 * Invariants enforced server-side regardless of what the client sends:
 *   - `email` and `preferredSlug` are pinned to the existing portfolio. The
 *     slug IS the deployed subdomain; letting an edit change it would orphan
 *     the live URL. The edit UI shows them read-only; this is the real guard.
 *   - The `PortfolioAsset` rows are rebuilt to exactly mirror the saved brief
 *     (the worker downloads files from those rows), and S3 objects for removed
 *     assets are cleaned up best-effort.
 *   - Regeneration respects the same soft cap as the feedback-only route:
 *     under cap → enqueue + GENERATING; at/over cap → the brief is still saved
 *     and a NEEDS_APPROVAL job is filed for an admin to release (so the edits
 *     are never lost).
 */
import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/rate-limit";
import { verifyManageLink } from "@/lib/portfolio/magic-link";
import {
  PortfolioFormSchema,
  collectAssetRefs,
  type PortfolioFormValues,
} from "@/lib/portfolio/schema";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";
import { limitRegenerate, limitTokenVerify } from "@/lib/portfolio/rate-limit";
import { createSignedDownloadUrl, deleteStorageObject } from "@/lib/storage";

/** Statuses during which a brief edit / regenerate must be refused. */
const BUSY_STATUSES = new Set(["PENDING", "GENERATING"]);

/** brand/viewCount are only meaningful for the showcase kinds. */
function showcaseKind(kind: string): boolean {
  return kind === "VIRAL_SCREENSHOT" || kind === "EXAMPLE_VIDEO";
}

/**
 * Build the `PortfolioAsset` create rows that exactly mirror a brief's assets.
 * Mirrors the submit route's mapping so edit + create stay identical.
 */
function assetCreateRows(
  brief: PortfolioFormValues,
): Prisma.PortfolioAssetCreateWithoutPortfolioInput[] {
  return collectAssetRefs(brief).map(({ kind, ref }, idx) => ({
    kind,
    storagePath: ref.storagePath,
    mimeType: ref.mimeType,
    sizeBytes: ref.sizeBytes,
    caption: ref.caption ?? null,
    brand: showcaseKind(kind) ? ref.brand ?? null : null,
    viewCount: showcaseKind(kind) ? ref.viewCount ?? null : null,
    sortOrder: idx,
  }));
}

async function authorize(
  req: NextRequest,
  id: string,
): Promise<{ ok: true } | { ok: false; res: NextResponse }> {
  const ipRl = await limitTokenVerify(getClientIp(req));
  if (!ipRl.allowed) {
    return {
      ok: false,
      res: NextResponse.json({ error: "Too many requests" }, { status: 429 }),
    };
  }
  const token = req.nextUrl.searchParams.get("token");
  if (!token) {
    return {
      ok: false,
      res: NextResponse.json({ error: "Missing token" }, { status: 401 }),
    };
  }
  const verified = await verifyManageLink(token);
  if (!verified || verified.portfolioId !== id) {
    return {
      ok: false,
      res: NextResponse.json(
        { error: "Invalid or expired link" },
        { status: 401 },
      ),
    };
  }
  return { ok: true };
}

// ─── GET: the editable brief ────────────────────────────────────────────────

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await authorize(req, id);
  if (!auth.ok) return auth.res;

  const portfolio = await prisma.portfolio.findUnique({
    where: { id },
    include: { assets: { orderBy: { sortOrder: "asc" } } },
  });
  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Sign a short-lived download URL per asset so the edit form can show the
  // creator their existing uploads (thumbnails / video previews).
  const assets = await Promise.all(
    portfolio.assets.map(async (a) => ({
      id: a.id,
      kind: a.kind,
      storagePath: a.storagePath,
      mimeType: a.mimeType,
      brand: a.brand,
      viewCount: a.viewCount,
      caption: a.caption,
      sortOrder: a.sortOrder,
      downloadUrl: await createSignedDownloadUrl(a.storagePath).catch(
        () => null,
      ),
    })),
  );

  return NextResponse.json({
    brief: portfolio.formData,
    assets,
    slug: portfolio.slug,
    email: portfolio.email,
    status: portfolio.status,
    canEdit: !BUSY_STATUSES.has(portfolio.status),
    regenerationCount: portfolio.regenerationCount,
    regenLimit: portfolio.regenLimit,
  });
}

// ─── PUT: save edits + regenerate ───────────────────────────────────────────

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await authorize(req, id);
  if (!auth.ok) return auth.res;

  const rl = await limitRegenerate(id);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  const body = (await req.json().catch(() => null)) as {
    brief?: unknown;
    feedback?: unknown;
  } | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const parsed = PortfolioFormSchema.safeParse(body.brief);
  if (!parsed.success) {
    const first = parsed.error.errors[0];
    return NextResponse.json(
      {
        error: first
          ? `${first.path.join(".")}: ${first.message}`
          : "Invalid brief",
      },
      { status: 400 },
    );
  }
  const feedback =
    typeof body.feedback === "string" && body.feedback.trim()
      ? body.feedback.trim().slice(0, 2000)
      : null;

  const portfolio = await prisma.portfolio.findUnique({
    where: { id },
    include: { assets: { select: { storagePath: true } } },
  });
  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (BUSY_STATUSES.has(portfolio.status)) {
    return NextResponse.json(
      { error: "A generation is already in progress" },
      { status: 409 },
    );
  }

  // Pin identity to the existing portfolio: the slug is the live subdomain and
  // must never drift on an edit; the email owns the magic links.
  const brief: PortfolioFormValues = {
    ...parsed.data,
    email: portfolio.email,
    preferredSlug: portfolio.slug,
  };

  // S3 objects to clean up: assets that were present before and are gone now.
  const newPaths = new Set(collectAssetRefs(brief).map((a) => a.ref.storagePath));
  const removedPaths = portfolio.assets
    .map((a) => a.storagePath)
    .filter((p) => !newPaths.has(p));

  const overCap = portfolio.regenerationCount >= portfolio.regenLimit;

  let jobId: string;
  try {
    const result = await prisma.$transaction(async (tx) => {
      // Re-check status under the transaction — a concurrent regenerate could
      // have flipped it to GENERATING between our read and here.
      const fresh = await tx.portfolio.findUnique({
        where: { id },
        select: { status: true },
      });
      if (!fresh || BUSY_STATUSES.has(fresh.status)) {
        throw new Error("BUSY");
      }

      // Rebuild the asset rows to exactly mirror the saved brief (the worker
      // downloads files from these rows). S3 cleanup happens after commit.
      await tx.portfolioAsset.deleteMany({ where: { portfolioId: id } });
      await tx.portfolio.update({
        where: { id },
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
          portfolioId: id,
          type: "REGENERATION",
          status: overCap ? "NEEDS_APPROVAL" : "QUEUED",
          feedback,
        },
      });
      return job.id;
    });
    jobId = result;
  } catch (err) {
    if (err instanceof Error && err.message === "BUSY") {
      return NextResponse.json(
        { error: "A generation is already in progress" },
        { status: 409 },
      );
    }
    console.error("[portfolio/brief PUT] persist failed:", err);
    return NextResponse.json(
      { error: "Could not save your changes. Please try again." },
      { status: 500 },
    );
  }

  // Best-effort S3 cleanup of removed assets — never fail the request on it.
  await Promise.all(
    removedPaths.map((p) =>
      deleteStorageObject(p).catch((e) =>
        console.error(`[portfolio/brief PUT] failed to delete ${p}:`, e),
      ),
    ),
  );

  if (overCap) {
    return NextResponse.json(
      {
        saved: true,
        queued: false,
        needsApproval: true,
        message:
          "Your changes are saved. You've reached the self-serve regeneration limit, so our team will review the rebuild.",
      },
      { status: 202 },
    );
  }

  try {
    const bullJobId = await enqueuePortfolioJob({
      portfolioId: id,
      jobId,
      type: "REGENERATION",
    });
    await prisma.portfolioJob.update({
      where: { id: jobId },
      data: { bullJobId },
    });
  } catch (err) {
    console.error("[portfolio/brief PUT] enqueue failed:", err);
    return NextResponse.json(
      { error: "Saved, but could not start the rebuild. Please try again." },
      { status: 500 },
    );
  }

  return NextResponse.json({ saved: true, queued: true });
}
