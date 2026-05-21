/**
 * Admin Popular Creators — toggle which PublicCreators surface on the
 * Inspiration page and assign their niche / rank.
 *
 * GET   /api/admin/inspiration/popular?search= — list creators with state
 * PATCH /api/admin/inspiration/popular — set a creator's popular state
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import {
  listCreatorsForAdmin,
  setCreatorPopular,
  setPopularSchema,
} from "@/lib/inspiration/popular-creators";

export async function GET(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const search = req.nextUrl.searchParams.get("search") ?? undefined;
  const creators = await listCreatorsForAdmin(search?.trim() || undefined);
  return NextResponse.json({ creators });
}

export async function PATCH(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = setPopularSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  try {
    const creator = await setCreatorPopular(parsed.data);
    return NextResponse.json({
      creator: {
        id: creator.id,
        isPopular: creator.isPopular,
        popularNicheId: creator.popularNicheId,
        popularRank: creator.popularRank,
      },
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to update creator";
    if (message === "Creator not found" || message === "Niche not found") {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
