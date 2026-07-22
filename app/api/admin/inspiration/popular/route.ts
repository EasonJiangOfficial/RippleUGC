/**
 * Admin Popular Creators — toggle which PublicCreators surface on the
 * Inspiration page and assign their niche / rank.
 *
 * GET    /api/admin/inspiration/popular?search= — list creators with state
 * PATCH  /api/admin/inspiration/popular — set a creator's popular state
 * DELETE /api/admin/inspiration/popular — remove a creator from the
 *        inspiration list (clears isPopular; durable — the daily sync won't
 *        re-add it). The PublicCreator row + its videos are kept.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import {
  listCreatorsForAdmin,
  removeCreatorFromInspiration,
  removeFromInspirationSchema,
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
        popularCampaignId: creator.popularCampaignId,
        popularRank: creator.popularRank,
      },
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to update creator";
    if (
      message === "Creator not found" ||
      message === "Niche not found" ||
      message === "Campaign not found"
    ) {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    // A campaign with no niche is a setup issue the admin can fix — surface it
    // as a 400 with the guidance message rather than an opaque 500.
    if (message.includes("no niche yet")) {
      return NextResponse.json({ error: message }, { status: 400 });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// ─── DELETE — Remove a creator from the inspiration list ─────────────────────
//
// Un-features a creator (clears isPopular + niche/rank). This is a durable
// removal: the daily-sync worker only scrapes creators where isPopular = true,
// so the removed creator will NOT be re-added on the next sync. The underlying
// PublicCreator row and its scraped videos are intentionally kept — use the
// DELETE handler on /api/admin/inspiration to hard-delete a creator entirely.
export async function DELETE(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = removeFromInspirationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  try {
    const creator = await removeCreatorFromInspiration(parsed.data);
    return NextResponse.json({ creator });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to remove creator";
    if (message === "Creator not found") {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
