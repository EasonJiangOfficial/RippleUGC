/**
 * Admin Popular Creators — toggle which PublicCreators surface on the
 * Inspiration page and assign their niche / rank.
 *
 * GET    /api/admin/inspiration/popular?search= — list creators with state
 * PATCH  /api/admin/inspiration/popular — set a creator's popular state
 * POST   /api/admin/inspiration/popular — set the MANUAL OVERRIDE
 *        (PROMOTE / EXCLUDE / AUTO). Promotion here ignores the >=10k view
 *        threshold and, unlike PATCH, needs no niche.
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
  setCreatorPopularOverride,
  setPopularOverrideSchema,
  setPopularSchema,
} from "@/lib/inspiration/popular-creators";

export async function GET(req: NextRequest) {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  const search = req.nextUrl.searchParams.get("search") ?? undefined;
  const creators = await listCreatorsForAdmin(search?.trim() || undefined);
  return NextResponse.json({ creators });
}

export async function PATCH(req: NextRequest) {
  const { error } = await requireAdmin("page:inspiration-content");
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
      message === "UGC Deal not found"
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

// ─── POST — Manual promote / exclude / hand back to auto ─────────────────────
//
// The owner's "just allow me to promote them manually" control (2026-07-26).
// Distinct from PATCH on purpose:
//   - PATCH is the niche-assignment path and REQUIRES a niche or campaign.
//   - POST is the pure popularity override and requires neither, matching
//     automatic promotion (which never sets a niche either). Requiring a niche
//     for the explicit override but not the automatic one would make the
//     manual control stricter than the thing it overrides.
//
// The promotion is durable: it writes the `promotedByAdmin` column that
// deriveAutoIsPopular reads, not just `isPopular` (which every sync and the
// daily reconcile pass rewrite from scratch). See setCreatorPopularOverride.
export async function POST(req: NextRequest) {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = setPopularOverrideSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  try {
    const creator = await setCreatorPopularOverride(parsed.data);
    return NextResponse.json({ creator });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to update creator";
    if (message === "Creator not found") {
      return NextResponse.json({ error: message }, { status: 404 });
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
  const { error } = await requireAdmin("page:inspiration-content");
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
