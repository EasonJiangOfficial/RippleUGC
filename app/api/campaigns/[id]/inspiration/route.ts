/**
 * GET  /api/campaigns/[id]/inspiration — list all inspiration sources + videos
 * POST /api/campaigns/[id]/inspiration — add a new inspiration source (scrapes immediately)
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import {
  resolveActingUserId,
  impersonationCookiePresent,
} from "@/lib/community";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  resolveCampaignNicheId,
  stampInspirationCreatorNicheFromCampaign,
} from "@/lib/campaign/niche-stamp";
import {
  findCampaignLinkByPublicCreator,
  linkPublicCreatorToCampaign,
  resolvePublicCreatorIdentity,
} from "@/lib/refresh/targets";
import {
  getCampaignInspirationSourceByLinkId,
  listCampaignInspirationSources,
} from "@/lib/refresh/inspiration-read";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import {
  addSourceSchema,
  YOUTUBE_CHANNEL_AMBIGUOUS_ERROR,
  YOUTUBE_CHANNEL_NOT_FOUND_ERROR,
  YOUTUBE_LOOKUP_UNAVAILABLE_ERROR,
} from "@/lib/inspiration/add-source-schema";
import { resolveYouTubeChannelByHandle } from "@/lib/scrape/youtube-inspiration";
import { brandDealInspirationResponse } from "@/lib/inspiration/brand-deals";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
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
    // A live brand deal the viewer is not in (the Inspiration page lists
    // every one): read-only, its popular creators only
    // (lib/inspiration/brand-deals.ts). Not under View-as, which stays
    // exactly as before.
    if (!impersonating) {
      const brandDeal = await brandDealInspirationResponse(id);
      if (brandDeal) return brandDeal;
    }
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND): a leader "viewing as" member M must not
  // read the tracked competitor/inspiration sources of a campaign owned by
  // ANOTHER brand M belongs to. Admit iff the campaign's owning org === the bound
  // org (`scopeOrgId`). 404 (this route's not-owned style). No-op off-impersonation.
  if (impersonating && !(await sessionControlsCampaign(scopeOrgId!, campaign))) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  const mapped = await listCampaignInspirationSources(id);
  // Niche id for the Same niche video-grid filter (own niche, else master's).
  const campaignNicheId = await resolveCampaignNicheId(id);

  // Read-only "View as" signal for the InspirationSection UI (its add / delete
  // / retry controls all fire mutations the middleware 403s while a session is
  // impersonating). Previously the section derived this from GET
  // /api/refresh/tags; with the user-side tag UI removed, THIS route carries
  // the signal on the fetch the section already makes. COOKIE-PRESENCE PARITY
  // (mirrors app/api/refresh/tags/route.ts): the Edge middleware's mutation
  // block fires on rc_impersonate cookie PRESENCE, not on a valid claim, so an
  // expired/ended-but-present cookie must still read as read-only. Self
  // sessions omit the flag entirely — the response stays byte-identical.
  if (impersonating || (await impersonationCookiePresent())) {
    return NextResponse.json({
      sources: mapped,
      campaignNicheId,
      readOnly: true,
    });
  }

  return NextResponse.json({ sources: mapped, campaignNicheId });
}

async function postHandler(req: NextRequest, { params }: Params) {
  // Pro feature — gate on EFFECTIVE plan (effectivePlan returns FREE for a
  // lapsed/undecided trial, so this no longer leaks to expired-trial MAX rows).
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  // Spend guardrail: adding/re-adding a source enqueues a RapidAPI scrape
  // (and an errored creator re-scrapes on every re-add). Cap to 20/hour per
  // user so a toggle/loop can't force unbounded on-demand scrapes.
  const rl = await checkRateLimit(`add-inspiration-source:${userId}`, {
    maxRequests: 20,
    windowSec: 60 * 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many inspiration sources added recently. Try again later." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: { id: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  // No hard per-campaign cap on inspiration sources — a campaign can track as
  // many competitor accounts as it needs. The 20/hour rate-limit above still
  // guards against a runaway loop forcing unbounded on-demand scrapes.

  const body = await parseJsonBody(req);
  const parsed = addSourceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { username, platform } = parsed.data;

  // ─── YouTube: resolve identity BEFORE creating anything ──────────────────
  //
  // A YouTube `PublicCreator.username` is historically a channel TITLE, and a
  // title is not an identity (production has one canonical title worn by five
  // distinct real channels). Resolving the typed @handle to a real `UC…`
  // channel id here — 1 quota unit — means every row this route creates is
  // unambiguous from birth. If it resolves to none, or to more than one, we
  // REFUSE with a plain message rather than saving a row that can never fill
  // or, worse, one that fills with someone else's videos.
  let ytChannelId: string | null = null;
  if (platform === "YOUTUBE") {
    const resolution = await resolveYouTubeChannelByHandle(username);
    if (resolution.status === "not-found") {
      return NextResponse.json(
        { error: YOUTUBE_CHANNEL_NOT_FOUND_ERROR },
        { status: 400 },
      );
    }
    if (resolution.status === "ambiguous") {
      return NextResponse.json(
        { error: YOUTUBE_CHANNEL_AMBIGUOUS_ERROR },
        { status: 400 },
      );
    }
    if (resolution.status === "unavailable") {
      return NextResponse.json(
        { error: YOUTUBE_LOOKUP_UNAVAILABLE_ERROR },
        { status: 503 },
      );
    }
    ytChannelId = resolution.channel.channelId;
  }

  // Resolve the shared PublicCreator IDENTITY FIRST (target-first, then a
  // case-insensitive adopt), so every step below — the duplicate check, the
  // scrape, the link, the niche stamp — operates on the row the campaign link
  // will actually render. The old code created/looked up the exact-lowercase
  // row and scraped + niche-stamped it BEFORE linking; when a legacy
  // mixed-case target already owned the handle, linkPublicCreatorToCampaign
  // adopted THAT row, so the freshly-forked lowercase row was scraped for
  // nothing (wasted RapidAPI call) and the visible source pointed at a stale
  // row. Resolving identity up front makes the scrape hit the adopted row.
  const { creator, created: isNewCreator } = await resolvePublicCreatorIdentity(
    platform,
    username,
  );

  // Check for duplicate link in this campaign
  const existing = await findCampaignLinkByPublicCreator(id, creator.id);
  if (existing) {
    return NextResponse.json(
      { error: "This account is already being tracked in this UGC deal" },
      { status: 409 }
    );
  }

  // Scrape if creator is new, was never scraped, OR the last scrape FAILED
  // (scrapeError set). A failed scrape still stamps lastScrapedAt, so without
  // the scrapeError check a creator that errored (e.g. the worker was down or
  // missing RAPIDAPI_KEY) would be stuck at 0 videos forever — re-adding it
  // would no-op. Including scrapeError lets a re-add re-trigger the scrape.
  const needsScrape = isNewCreator || !creator.lastScrapedAt || !!creator.scrapeError;

  // Stamp the resolved channel id onto the row BEFORE the scrape is queued, so
  // the worker refreshes an identity-anchored row instead of re-resolving a
  // title. Written unconditionally for YouTube (the value is authoritative and
  // permanent) but never blanked for any other platform.
  if (ytChannelId && creator.ytChannelId !== ytChannelId) {
    await prisma.publicCreator.update({
      where: { id: creator.id },
      data: { ytChannelId },
    });
  }

  if (needsScrape) {
    // Clear previous scrape error before retrying
    if (!isNewCreator && creator.scrapeError) {
      await prisma.publicCreator.update({
        where: { id: creator.id },
        data: { scrapeError: null },
      });
    }

    // Queue scrape to Railway worker (Vercel IPs get rate-limited by Instagram)
    const { scrapeQueue } = await import("@/lib/queue");
    await scrapeQueue.add(`scrape-${creator.id}`, { creatorId: creator.id }, {
      jobId: `scrape-${creator.id}-${Date.now()}`,
    });
    console.log(`[Inspiration POST] Queued scrape for ${platform} @${username} on Railway worker`);
  }

  const linkId = await linkPublicCreatorToCampaign({
    campaignId: id,
    publicCreatorId: creator.id,
    platform,
    username,
    origin: "MANUAL",
  });

  await stampInspirationCreatorNicheFromCampaign(id, creator.id);

  const mapped = await getCampaignInspirationSourceByLinkId(linkId, id);
  if (!mapped) {
    return NextResponse.json({ error: "Failed to load inspiration source" }, { status: 500 });
  }

  console.log(`[Inspiration POST] Added ${platform} @${username} to campaign ${id} (shared creator ${creator.id})`);
  return NextResponse.json({ source: mapped }, { status: 201 });
}

export const POST = routeHandler("campaigns/[id]/inspiration POST", postHandler);
