/**
 * Brand-logo library management for the Portfolio Builder dashboard.
 *
 *  GET    /api/admin/portfolio-builder/brands?source=&status=  — list brands
 *  POST   /api/admin/portfolio-builder/brands                  — create an
 *         ADMIN brand (created APPROVED)
 *  PATCH  /api/admin/portfolio-builder/brands                  — update one
 *         brand: toggle active, approve / reject (moderation), edit fields,
 *         or merge a USER_SUBMITTED duplicate into a canonical brand
 *  DELETE /api/admin/portfolio-builder/brands?id=<id>          — delete a brand
 *
 * Admin-only. USER_SUBMITTED rows are auto-ingested when a creator uploads a
 * custom logo for a brand not yet in the library (see lib/portfolio/
 * brand-ingest.ts) — this route lets the admin review / approve / dedupe them.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type {
  PortfolioBrandSource,
  PortfolioBrandStatus,
  Prisma,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { getPublicUrl, headObject } from "@/lib/storage";
import { normalizeSlug } from "@/lib/portfolio/slug";
import {
  isPortfolioBrandLogoPath,
  PORTFOLIO_BRAND_LOGO_PREFIX,
} from "@/lib/portfolio/asset-paths";
import { routeHandler } from "@/lib/api/json-boundary";

/**
 * Task #131: MUST mirror `ALLOWED_MIME`/`MAX_SIZE` in
 * `app/api/admin/portfolio-builder/brands/upload-url/route.ts` — that route
 * mints the presigned URL this `logoPath` was uploaded through, and this is
 * the confirm step that re-derives the truth from S3 instead of trusting the
 * request body.
 */
const LOGO_ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/svg+xml",
]);
const LOGO_MAX_SIZE = 5 * 1024 * 1024; // 5 MB
// Re-exported from the shared module so this route and its older twin
// (app/api/admin/portfolio-brands/route.ts) cannot drift apart again.
const LOGO_PATH_PREFIX = PORTFOLIO_BRAND_LOGO_PREFIX;

const SOURCES: PortfolioBrandSource[] = ["ADMIN", "USER_SUBMITTED"];
const STATUSES: PortfolioBrandStatus[] = ["PENDING", "APPROVED", "REJECTED"];

// ─── GET ─────────────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const sourceParam = req.nextUrl.searchParams.get("source");
  const statusParam = req.nextUrl.searchParams.get("status");

  const where: Prisma.PortfolioBrandWhereInput = {};
  if (sourceParam && SOURCES.includes(sourceParam as PortfolioBrandSource)) {
    where.source = sourceParam as PortfolioBrandSource;
  }
  if (statusParam && STATUSES.includes(statusParam as PortfolioBrandStatus)) {
    where.status = statusParam as PortfolioBrandStatus;
  }

  const brands = await prisma.portfolioBrand.findMany({
    where,
    orderBy: [{ status: "asc" }, { sortOrder: "asc" }, { name: "asc" }],
  });

  return NextResponse.json({
    brands: brands.map((b) => ({
      id: b.id,
      name: b.name,
      slug: b.slug,
      logoPath: b.logoPath,
      logoUrl: getPublicUrl(b.logoPath),
      websiteUrl: b.websiteUrl,
      active: b.active,
      sortOrder: b.sortOrder,
      source: b.source,
      status: b.status,
      mergedIntoId: b.mergedIntoId,
      submittedByPortfolioId: b.submittedByPortfolioId,
      createdAt: b.createdAt.toISOString(),
    })),
  });
}

// ─── POST — create an ADMIN brand ────────────────────────────────────────────

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  logoPath: z.string().trim().min(1).max(512),
  websiteUrl: z.string().url().max(512).optional(),
  active: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.errors[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const data = parsed.data;

  // Task #131 — ownership + post-upload re-verify, BEFORE any lookup/create.
  // `logoPath` is a client-supplied string; without the prefix check a
  // request could name an arbitrary key anywhere in the bucket. Only a path
  // this admin's own upload-url call could have minted is accepted, and only
  // after `headObject` confirms real bytes exist there within the allowlisted
  // type/size — never the request body's (absent) claims about them.
  //
  // UPGRADED 2026-08-28 from `startsWith(LOGO_PATH_PREFIX)` to the full shape
  // check. A bare prefix test is satisfied by
  // `portfolio-assets/brand-logos/../../<someone-elses-prefix>/x`, which S3
  // stores literally but which any normalising hop can collapse back out of the
  // prefix. `isPortfolioBrandLogoPath` pins the remainder to exactly
  // `<cuid2>.<ext>`, so nothing survives to climb with.
  if (!isPortfolioBrandLogoPath(data.logoPath)) {
    return NextResponse.json({ error: "Invalid logo path" }, { status: 400 });
  }
  const head = await headObject(data.logoPath);
  if (!head || (head.contentLength ?? 0) <= 0) {
    return NextResponse.json(
      { error: "Logo upload not found. Please upload it again." },
      { status: 400 },
    );
  }
  if (!head.contentType || !LOGO_ALLOWED_MIME.has(head.contentType)) {
    return NextResponse.json(
      { error: "Only JPEG, PNG, WebP or SVG images are allowed" },
      { status: 415 },
    );
  }
  if (head.contentLength! > LOGO_MAX_SIZE) {
    return NextResponse.json(
      { error: "Logo exceeds the 5 MB limit" },
      { status: 413 },
    );
  }

  const slug = normalizeSlug(data.name) || `brand-${Date.now()}`;

  const existing = await prisma.portfolioBrand.findFirst({
    where: { OR: [{ name: data.name }, { slug }] },
    select: { id: true },
  });
  if (existing) {
    return NextResponse.json(
      { error: "A brand with that name already exists" },
      { status: 409 },
    );
  }

  const brand = await prisma.portfolioBrand.create({
    data: {
      name: data.name,
      slug,
      logoPath: data.logoPath,
      websiteUrl: data.websiteUrl ?? null,
      active: data.active ?? true,
      sortOrder: data.sortOrder ?? 0,
      source: "ADMIN",
      status: "APPROVED",
      createdBy: userId,
    },
  });
  return NextResponse.json({ brand });
}

export const POST = routeHandler("admin/portfolio-builder/brands POST", postHandler);

// ─── PATCH — update / moderate / merge ───────────────────────────────────────

const updateSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().trim().min(1).max(120).optional(),
    logoPath: z.string().trim().min(1).max(512).optional(),
    websiteUrl: z.string().url().max(512).nullable().optional(),
    active: z.boolean().optional(),
    sortOrder: z.number().int().optional(),
    status: z.enum(["PENDING", "APPROVED", "REJECTED"]).optional(),
    /** When set, merge this (duplicate) brand into the target canonical id. */
    mergeIntoId: z.string().min(1).optional(),
  })
  .refine((v) => v.id !== v.mergeIntoId, {
    message: "Cannot merge a brand into itself",
    path: ["mergeIntoId"],
  });

async function patchHandler(req: NextRequest) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const body = await req.json().catch(() => null);
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.errors[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const { id, mergeIntoId, ...rest } = parsed.data;

  const brand = await prisma.portfolioBrand.findUnique({ where: { id } });
  if (!brand) {
    return NextResponse.json({ error: "Brand not found" }, { status: 404 });
  }

  // ── Dedupe path: merge a duplicate into a canonical brand. ──
  if (mergeIntoId) {
    const target = await prisma.portfolioBrand.findUnique({
      where: { id: mergeIntoId },
      select: { id: true },
    });
    if (!target) {
      return NextResponse.json(
        { error: "Merge target not found" },
        { status: 404 },
      );
    }
    const merged = await prisma.portfolioBrand.update({
      where: { id },
      data: {
        mergedIntoId: mergeIntoId,
        status: "REJECTED",
        active: false,
      },
    });
    return NextResponse.json({ brand: merged, merged: true });
  }

  // ── Standard update / moderation path. ──
  //
  // THE SAME CHECK THE POST HANDLER MAKES. This was the second door onto
  // `logoPath` and it had no lock at all: POST validated the key and PATCH
  // wrote whatever it was sent, so the guard above bought nothing — an admin
  // could create a brand with a legitimate logo and then PATCH the column to
  // any key in the shared bucket, which `getPublicUrl` then publishes on the
  // portfolio site. Every writer of a storage key must validate; see
  // `__tests__/security/storage-key-writers-guard.test.ts`.
  if (rest.logoPath !== undefined && !isPortfolioBrandLogoPath(rest.logoPath)) {
    return NextResponse.json({ error: "Invalid logo path" }, { status: 400 });
  }

  const updated = await prisma.portfolioBrand.update({
    where: { id },
    data: {
      ...(rest.name !== undefined
        ? {
            name: rest.name,
            slug: normalizeSlug(rest.name) || `brand-${Date.now()}`,
          }
        : {}),
      ...(rest.logoPath !== undefined ? { logoPath: rest.logoPath } : {}),
      ...(rest.websiteUrl !== undefined
        ? { websiteUrl: rest.websiteUrl }
        : {}),
      ...(rest.active !== undefined ? { active: rest.active } : {}),
      ...(rest.sortOrder !== undefined ? { sortOrder: rest.sortOrder } : {}),
      ...(rest.status !== undefined
        ? {
            status: rest.status,
            // Approving makes it pickable; rejecting hides it from the form.
            ...(rest.status === "APPROVED" ? { active: true } : {}),
            ...(rest.status === "REJECTED" ? { active: false } : {}),
          }
        : {}),
    },
  });
  return NextResponse.json({ brand: updated });
}

export const PATCH = routeHandler("admin/portfolio-builder/brands PATCH", patchHandler);

// ─── DELETE ──────────────────────────────────────────────────────────────────

async function deleteHandler(req: NextRequest) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const id = req.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "Missing id" }, { status: 400 });
  }

  const exists = await prisma.portfolioBrand.findUnique({
    where: { id },
    select: { id: true },
  });
  if (!exists) {
    return NextResponse.json({ error: "Brand not found" }, { status: 404 });
  }

  await prisma.portfolioBrand.delete({ where: { id } });
  return NextResponse.json({ deleted: true });
}

export const DELETE = routeHandler("admin/portfolio-builder/brands DELETE", deleteHandler);
