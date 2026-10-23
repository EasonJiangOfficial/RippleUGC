/**
 * Admin CRUD for the portfolio brand-logo library.
 *
 *  GET    /api/admin/portfolio-brands           — list all brands
 *  POST   /api/admin/portfolio-brands           — create a brand
 *  PATCH  /api/admin/portfolio-brands           — update a brand by id
 *  DELETE /api/admin/portfolio-brands?id=<id>   — delete a brand
 *
 * Admin-only. The library starts empty; admins populate it over time.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { getPublicUrl } from "@/lib/storage";
import { normalizeSlug } from "@/lib/portfolio/slug";
import { isPortfolioBrandLogoPath } from "@/lib/portfolio/asset-paths";
import { routeHandler } from "@/lib/api/json-boundary";

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  logoPath: z.string().trim().min(1).max(512),
  websiteUrl: z.string().url().max(512).optional(),
  active: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

const updateSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(120).optional(),
  logoPath: z.string().trim().min(1).max(512).optional(),
  websiteUrl: z.string().url().max(512).nullable().optional(),
  active: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

export async function GET() {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const brands = await prisma.portfolioBrand.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  return NextResponse.json({
    brands: brands.map((b) => ({ ...b, logoUrl: getPublicUrl(b.logoPath) })),
  });
}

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

  // `logoPath` is a client-supplied string that lands in a column
  // `getPublicUrl` later publishes (see the GET above). Unvalidated, it named
  // ANY key in the shared bucket — this route and its PATCH were both doors
  // onto `PortfolioBrand.logoPath` with no lock, while the newer twin at
  // app/api/admin/portfolio-builder/brands/route.ts checked its POST. Admin
  // -gated is not a substitute for validated: the guard is about what the key
  // may NAME, not who is asking.
  if (!isPortfolioBrandLogoPath(data.logoPath)) {
    return NextResponse.json({ error: "Invalid logo path" }, { status: 400 });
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
      createdBy: userId,
    },
  });
  return NextResponse.json({ brand });
}

export const POST = routeHandler("admin/portfolio-brands POST", postHandler);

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
  const { id, ...rest } = parsed.data;

  // Same check as POST — the update path is a writer too.
  if (rest.logoPath !== undefined && !isPortfolioBrandLogoPath(rest.logoPath)) {
    return NextResponse.json({ error: "Invalid logo path" }, { status: 400 });
  }

  const exists = await prisma.portfolioBrand.findUnique({
    where: { id },
    select: { id: true },
  });
  if (!exists) {
    return NextResponse.json({ error: "Brand not found" }, { status: 404 });
  }

  const brand = await prisma.portfolioBrand.update({
    where: { id },
    data: {
      ...(rest.name !== undefined ? { name: rest.name } : {}),
      ...(rest.name !== undefined
        ? { slug: normalizeSlug(rest.name) || `brand-${Date.now()}` }
        : {}),
      ...(rest.logoPath !== undefined ? { logoPath: rest.logoPath } : {}),
      ...(rest.websiteUrl !== undefined
        ? { websiteUrl: rest.websiteUrl }
        : {}),
      ...(rest.active !== undefined ? { active: rest.active } : {}),
      ...(rest.sortOrder !== undefined ? { sortOrder: rest.sortOrder } : {}),
    },
  });
  return NextResponse.json({ brand });
}

export const PATCH = routeHandler("admin/portfolio-brands PATCH", patchHandler);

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

export const DELETE = routeHandler("admin/portfolio-brands DELETE", deleteHandler);
