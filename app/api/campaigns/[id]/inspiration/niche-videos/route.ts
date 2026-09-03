/**
 * GET /api/campaigns/[id]/inspiration/niche-videos
 *
 * The reference picker's "Niche" tab: every inspiration video that shares this
 * campaign's niche — library-wide, not just the accounts this campaign tracks
 * (that is what the sibling `GET /api/campaigns/[id]/inspiration` already
 * serves, and what the picker's "This campaign" tab renders).
 *
 * Why the niche is resolved SERVER-side from the campaign id rather than taken
 * as a `?nicheId=` param: `resolveCampaignNicheId`
 * (lib/campaign/niche-stamp.ts) is the one definition of "this campaign's
 * niche" — own `nicheId`, else the exact master's, else the brand's same-name
 * master. Re-deriving that on the client would be a second implementation that
 * could drift, and it would let a caller scope the listing to any niche id it
 * cared to guess.
 *
 * Response:
 *   {
 *     niche: { id, name } | null,   // null ⇒ this campaign has no niche
 *     items: InspirationVideoCard[],
 *     nextCursor: string | null
 *   }
 *
 * `niche: null` is a first-class answer, not an error — the picker renders
 * "this campaign has no niche yet" instead of a blank grid.
 *
 * Query params: `cursor`, `limit` — the same opaque cursor + page size
 * `GET /api/inspiration/videos` uses (same underlying listing).
 *
 * READ-ONLY with respect to niches: nothing here writes `popularNicheId`, so a
 * manually-set creator niche (`hasManuallySetNiche`) is never touched.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireInspirationUser } from "@/lib/plan";
import { resolveActingUserId } from "@/lib/community";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { resolveCampaignNicheId } from "@/lib/campaign/niche-stamp";
import { listNicheInspirationVideos } from "@/lib/inspiration/videos-list";

type Params = { params: Promise<{ id: string }> };

function parseLimit(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return n;
}

/** The empty answer for "this campaign has no niche" — one literal, one shape. */
const NO_NICHE = { niche: null, items: [], nextCursor: null } as const;

export async function GET(req: NextRequest, { params }: Params) {
  // Pro gate FIRST. The rows this returns are TrendVideo / PublicCreatorVideo
  // catalogue rows — the exact corpus `GET /api/inspiration/videos` gates.
  // Without this the niche tab would be a bypass for the same content.
  // (The sibling campaign-inspiration GET is deliberately on a WIDER gate: it
  // returns only the campaign's OWN scraped sources.)
  //
  // ⬅️ MOVED `requireSoftwareFeatureUser` -> `requireInspirationUser`
  // (2026-09-03). The comment above already named the invariant — "the exact
  // corpus GET /api/inspiration/videos gates" — and that sibling stopped
  // admitting LITE today (owner: *"limit the inspiration page to pro and max
  // plan no lite"*). Leaving this route on the old guard would have made the
  // composer's "Niche" tab a working, library-wide read for exactly the tier
  // the ruling excludes: the bypass this line exists to prevent, one gate
  // later. THIS ROUTE FOLLOWS `/api/inspiration/videos`, whatever it is on.
  const { error: planError } = await requireInspirationUser();
  if (planError) return planError;

  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    // brandId/userId/masterCampaignId feed the impersonation tenant guard below.
    select: { id: true, brandId: true, userId: true, masterCampaignId: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND) — identical rule to the sibling
  // inspiration GET: a leader "viewing as" member M must not read through a
  // campaign owned by ANOTHER brand M belongs to. 404 (no enumeration oracle).
  // No-op off-impersonation.
  if (impersonating && !(await sessionControlsCampaign(scopeOrgId!, campaign))) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  try {
    const nicheId = await resolveCampaignNicheId(id);
    if (!nicheId) return NextResponse.json(NO_NICHE);

    // The NAME is what the picker says out loud ("nothing in Fitness yet"), so
    // a dangling id reads as "no niche" rather than rendering a blank label.
    const niche = await prisma.niche.findUnique({
      where: { id: nicheId },
      select: { id: true, name: true },
    });
    if (!niche) return NextResponse.json(NO_NICHE);

    const sp = req.nextUrl.searchParams;
    const page = await listNicheInspirationVideos({
      nicheId: niche.id,
      cursor: sp.get("cursor"),
      limit: parseLimit(sp.get("limit")),
    });
    return NextResponse.json({ niche, ...page });
  } catch (err) {
    console.error("[campaigns/inspiration/niche-videos] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load niche videos." },
      { status: 500 },
    );
  }
}
