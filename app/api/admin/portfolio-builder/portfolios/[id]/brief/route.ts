/**
 * Admin portfolio brief — fetch + edit-and-regenerate (admin, unlimited).
 *
 *   GET  /api/admin/portfolio-builder/portfolios/[id]/brief → editable brief
 *   PUT  /api/admin/portfolio-builder/portfolios/[id]/brief → save + regenerate
 *
 * Admin-only (requireAdmin). Mirrors the creator magic-link brief route, but
 * authorized by admin session and UNLIMITED (no regen cap / NEEDS_APPROVAL).
 * Shares saveBriefAndRegenerate so edit semantics stay identical to the
 * creator path (assets rebuilt to mirror the brief; whole site regenerates).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { PortfolioFormSchema } from "@/lib/portfolio/schema";
import {
  BUSY_STATUSES,
  saveBriefAndRegenerate,
} from "@/lib/portfolio/edit-brief";
import { createSignedDownloadUrl } from "@/lib/storage";
import { routeHandler } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const { id } = await params;
  const portfolio = await prisma.portfolio.findUnique({
    where: { id },
    include: { assets: { orderBy: { sortOrder: "asc" } } },
  });
  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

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
      downloadUrl: await createSignedDownloadUrl(a.storagePath).catch(() => null),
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

async function putHandler(req: NextRequest, { params }: Params) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const { id } = await params;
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

  const result = await saveBriefAndRegenerate({
    portfolioId: id,
    brief: parsed.data,
    feedback,
    unlimited: true,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ saved: true, queued: result.queued });
}

export const PUT = routeHandler(
  "admin/portfolio-builder/portfolios/[id]/brief PUT",
  putHandler,
);
