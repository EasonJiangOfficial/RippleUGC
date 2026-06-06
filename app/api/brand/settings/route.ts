import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

const brandFields = {
  id: true,
  name: true,
  email: true,
  brandName: true,
  brandLogo: true,
  brandWebsite: true,
  brandColors: true,
  brandSlug: true,
} as const;

const patchSchema = z.object({
  brandName: z.string().min(1).max(200).optional(),
  brandLogo: z.string().url().max(2048).optional(),
  brandWebsite: z.string().url().max(2048).optional(),
  brandColors: z
    .object({
      primary: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color"),
      secondary: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color"),
      // Optional page background for the brand portal. null = use the default
      // theme background. Text/cards auto-adjust for contrast (BrandThemeInjector).
      background: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color")
        .nullable()
        .optional(),
    })
    .optional(),
  name: z.string().min(1).max(100).optional(),
  brandSlug: z
    .string()
    .min(3, "Slug must be at least 3 characters")
    .max(30, "Slug must be at most 30 characters")
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      "Slug must be lowercase alphanumeric with hyphens only",
    )
    .optional(),
});

/**
 * GET /api/brand/settings
 * Return the current brand user's profile settings.
 */
export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { ...brandFields, role: true },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  if (user.role !== "BRAND") {
    return NextResponse.json(
      { error: "Only brand accounts can access brand settings" },
      { status: 403 },
    );
  }

  const { role: _role, ...profile } = user;
  return NextResponse.json(profile);
}

/**
 * PATCH /api/brand/settings
 * Update the current brand user's profile settings.
 */
export async function PATCH(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const existing = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });

  if (!existing) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  if (existing.role !== "BRAND") {
    return NextResponse.json(
      { error: "Only brand accounts can access brand settings" },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const { brandColors, brandSlug, ...rest } = parsed.data;

  const data: Record<string, unknown> = { ...rest };
  if (brandColors !== undefined) {
    data.brandColors = brandColors;
  }

  if (brandSlug !== undefined) {
    const slugTaken = await prisma.user.findFirst({
      where: { brandSlug, id: { not: userId! } },
      select: { id: true },
    });
    if (slugTaken) {
      return NextResponse.json(
        { error: "This slug is already taken" },
        { status: 409 },
      );
    }
    data.brandSlug = brandSlug;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json(
      { error: "No fields to update" },
      { status: 400 },
    );
  }

  const updated = await prisma.user.update({
    where: { id: userId! },
    data,
    select: brandFields,
  });

  return NextResponse.json(updated);
}
