/**
 * GET /api/admin/portfolio-builder/portfolios/[id]
 *
 * Full admin detail for one portfolio: brief (formData), status, live URL,
 * deployment info, and the complete job / revision history.
 *
 * Admin-only.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { getPublicUrl } from "@/lib/storage";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const { id } = await params;

  const portfolio = await prisma.portfolio.findUnique({
    where: { id },
    include: {
      jobs: { orderBy: { createdAt: "desc" } },
      assets: { orderBy: { sortOrder: "asc" } },
      user: { select: { id: true, email: true, name: true } },
    },
  });
  if (!portfolio) {
    return NextResponse.json({ error: "Portfolio not found" }, { status: 404 });
  }

  // Resolve the live URL (verified custom domain wins over the subdomain).
  const host =
    portfolio.customDomain && portfolio.customDomainVerified
      ? portfolio.customDomain
      : portfolio.subdomain;
  const liveUrl =
    host && (portfolio.status === "LIVE_TRIAL" || portfolio.status === "PAID")
      ? `https://${host}`
      : null;

  return NextResponse.json({
    portfolio: {
      id: portfolio.id,
      slug: portfolio.slug,
      email: portfolio.email,
      status: portfolio.status,
      // Linked Ripple account (null until claimed or admin-linked). Drives the
      // owner card in the admin detail view.
      owner: portfolio.user
        ? {
            id: portfolio.user.id,
            email: portfolio.user.email,
            name: portfolio.user.name,
          }
        : null,
      formData: portfolio.formData,
      briefVersion: portfolio.briefVersion,
      subdomain: portfolio.subdomain,
      customDomain: portfolio.customDomain,
      customDomainVerified: portfolio.customDomainVerified,
      vercelDeploymentUrl: portfolio.vercelDeploymentUrl,
      liveUrl,
      generationError: portfolio.generationError,
      regenerationCount: portfolio.regenerationCount,
      regenLimit: portfolio.regenLimit,
      paidAt: portfolio.paidAt?.toISOString() ?? null,
      trialStartedAt: portfolio.trialStartedAt?.toISOString() ?? null,
      trialEndsAt: portfolio.trialEndsAt?.toISOString() ?? null,
      createdAt: portfolio.createdAt.toISOString(),
      updatedAt: portfolio.updatedAt.toISOString(),
      jobs: portfolio.jobs.map((j) => ({
        id: j.id,
        type: j.type,
        status: j.status,
        feedback: j.feedback,
        errorMessage: j.errorMessage,
        errorPhase: j.errorPhase,
        errorContext: j.errorContext,
        durationMs: j.durationMs,
        startedAt: j.startedAt?.toISOString() ?? null,
        finishedAt: j.finishedAt?.toISOString() ?? null,
        createdAt: j.createdAt.toISOString(),
      })),
      assets: portfolio.assets.map((a) => ({
        id: a.id,
        kind: a.kind,
        url: getPublicUrl(a.storagePath),
        caption: a.caption,
      })),
    },
  });
}
