/**
 * /api/marketplace/saved — a BRAND's creator shortlist (SavedCreator).
 *
 *   GET    → the brand's shortlist as public-safe directory cards.
 *   POST   → save a creator (body { slug }).
 *   DELETE → remove a creator (body { slug }).
 *
 * All three require a brand session (requireBrandSession → 401 not signed in /
 * 403 not a brand). Everything is keyed on the public `slug`; the creator's
 * internal user id never crosses the boundary. Mutations are idempotent and
 * return the helper's status on a soft failure (404 unknown slug / 400 self-save).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import {
  saveCreator,
  unsaveCreator,
  listSavedCreators,
} from "@/lib/marketplace/saved";

/** Body for POST/DELETE — a single public creator slug. */
const slugBodySchema = z.object({
  slug: z.string().trim().min(1).max(120),
});

/** Parse + validate the JSON body, or return a 400 NextResponse. */
async function readSlug(
  req: NextRequest,
): Promise<{ slug: string } | { error: NextResponse }> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return { error: NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }) };
  }
  const parsed = slugBodySchema.safeParse(body);
  if (!parsed.success) {
    return { error: NextResponse.json({ error: "A creator slug is required." }, { status: 400 }) };
  }
  return { slug: parsed.data.slug };
}

export async function GET() {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const creators = await listSavedCreators(brand.brandId);
  return NextResponse.json({ creators });
}

export async function POST(req: NextRequest) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const parsed = await readSlug(req);
  if ("error" in parsed) return parsed.error;

  const result = await saveCreator(brand.brandId, parsed.slug);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const parsed = await readSlug(req);
  if ("error" in parsed) return parsed.error;

  const result = await unsaveCreator(brand.brandId, parsed.slug);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}
