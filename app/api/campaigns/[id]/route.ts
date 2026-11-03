/**
 * GET    /api/campaigns/[id] — get a single campaign with full account + post details
 * PATCH  /api/campaigns/[id] — rename / recolor a campaign
 * DELETE /api/campaigns/[id] — delete a campaign (accounts become unassigned)
 */
import { loadBoostEndedIds } from "@/lib/campaign/boost-ended";
import { NextRequest, NextResponse } from "next/server";
import {
  EDIT_HOLD_REQUEST_SELECT,
} from "@/lib/posts/editor-hold";
import { differenceInDays, isBefore } from "date-fns";
import { isAccountTokenExpired } from "@/lib/accounts/token-expired";
import { needsTikTokBusinessReconnect } from "@/lib/providers/pfm-tiktok-business";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { resolveActingUserId } from "@/lib/community";
import {
  sessionControlsCampaign,
  connectedAccountScopeWhere,
} from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { getPublicUrl } from "@/lib/storage";
import { getPublicUrlSafe } from "@/lib/media/safe-url";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { toNumOrNull } from "@/lib/money";
import { dissolveCampaign, CampaignDeleteBlockedError } from "@/lib/campaign-delete";
import {
  applyCreatorDealPatch,
  FACEBOOK_CAPABILITY_SELECT,
  isBrandSponsoredReplica,
} from "@/lib/campaigns/deal-write";
import { DEAL_NAME_TAKEN_MESSAGE } from "@/lib/org/member-deal-edit";
import { partnerInstagramFacebookDefault } from "@/lib/connected-account/boosted-facebook-crosspost";
import { reallyScheduledWhere } from "@/lib/posts/really-scheduled-where";
import {
  buildReviewLinkSurface,
  REVIEW_LINK_RAW_COLUMNS,
} from "@/lib/review-link/surface";
import {
  CAMPAIGN_SCHEDULED_POSTS_ROW_CAP,
  CAMPAIGN_FINISHED_POST_STATUSES,
  compareCampaignPostWireOrder,
} from "@/lib/campaigns/scheduled-post-window";
import type { Prisma, PostStatus } from "@prisma/client";

type SwelloCapabilityAccount = {
  id: string; provider: string; platform: string; platformUserId: string; providerAccountId: string | null;
  swelloAccountMapping?: { remoteAccountId: number; connectedAccountId: string | null; platform: string; schedulable: boolean; facebookLinked: boolean | null;
    trialReelEligible?: boolean | null;
    creatorMapping: { campaignId: string; creatorUserId: string; revokedAt: Date | null } } | null;
};
/** The scoped, schedulable Swello mapping of this deal's partner Instagram row, or null. */
function verifiedInstagramMapping(account: SwelloCapabilityAccount, campaign: { id: string; userId: string }) {
  const mapping = account.swelloAccountMapping;
  return account.provider === "PARTNER" && account.platform === "INSTAGRAM" &&
    mapping?.connectedAccountId === account.id && mapping.platform === "INSTAGRAM" && mapping.schedulable &&
    account.providerAccountId === String(mapping.remoteAccountId) && account.platformUserId === `partner:swello:${mapping.remoteAccountId}` &&
    !mapping.creatorMapping.revokedAt && mapping.creatorMapping.campaignId === campaign.id &&
    mapping.creatorMapping.creatorUserId === campaign.userId
    ? mapping : null;
}
function facebookCapability(account: SwelloCapabilityAccount, campaign: { id: string; userId: string }): boolean | null {
  return verifiedInstagramMapping(account, campaign)?.facebookLinked ?? null;
}
function trialReelAvailable(account: SwelloCapabilityAccount, campaign: { id: string; userId: string }): boolean {
  return verifiedInstagramMapping(account, campaign)?.trialReelEligible === true;
}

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

  // REASSIGNMENT ESCAPE (codex F3-r4): the parent campaign is tenant-scoped
  // below (~:185), but `scheduledPosts.targets` serializes each target's full
  // PostTarget row + its connectedAccount handle. A target's connectedAccount can
  // be REASSIGNED to another org's campaign after this campaign's guard passes,
  // leaking the foreign connectedAccountId / handle / platformPostId / privacy
  // flags / publishing metadata. Embed the scope as a RELATION predicate on the
  // target's connectedAccount so its CURRENT campaign is read ATOMICALLY with the
  // target (no snapshot-set check/use race). `null` off-impersonation → the
  // predicate is a no-op (`where: {}`), so self-access is byte-identical.
  const accountScopeWhere = impersonating
    ? await connectedAccountScopeWhere(scopeOrgId!, userId!)
    : null;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    include: {
      brand: {
        // brandColors: the sponsoring brand's theme JSON — the creator-facing
        // campaign page re-skins itself with the brand's colors (Ripple logo
        // kept). Colors only; validated client-side via parseBrandThemeColors.
        // brandLogo: the sponsoring brand's uploaded logo (storage path or
        // https URL). Resolved to `brandLogoUrl` below so the creator-facing
        // campaign header can show it beside the brand's campaign.
        select: {
          id: true,
          brandName: true,
          name: true,
          brandColors: true,
          brandLogo: true,
          // orgType: drives `brandSponsored` below — a COMMUNITY-org replica is
          // creator-owned, so the page shows its edit affordances (daily target,
          // hashtags, pay, name) even though it carries a brandId.
          orgType: true,
        },
      },
      connectedAccounts: {
        // Exclude soft-disconnected rows so a disconnected account can't read
        // as "connected" on the campaign + wizard connect views (a soft
        // disconnect keeps the row, setting disconnectedAt). Without this a
        // reconnect's completion predicate ("campaign has platform P") could
        // match a stale disconnected row and mislead the connect card. Mirrors
        // the `disconnectedAt: null` filter in app/api/accounts/route.ts.
        where: { disconnectedAt: null },
        select: {
          id: true,
          platform: true,
          username: true,
          platformUserId: true,
          provider: true,
          providerAccountId: true,
          swelloAccountMapping: { select: FACEBOOK_CAPABILITY_SELECT },
          // Which PFM connection type the row holds — drives
          // needsTikTokBusinessReconnect below.
          providerPlatformSlug: true,
          tokenExpiresAt: true,
          // Health-sweep #40: PFM's transparent refresh covers routine token
          // refresh but NOT a dead refresh token / revoked permission /
          // invalidated session — the worker publish path stamps this when
          // it classifies one of those (lib/posts/needs-reauth.ts). Mirrors
          // the select in app/api/accounts/route.ts.
          needsReauthAt: true,
          cookieLinkedAt: true,
          cookieExpiresAt: true,
          // TOMBSTONE (2026-08-08): `autoWarmup` — dropped with the in-app
          // warmup product.
          createdAt: true,
        },
      },
      // scheduledPosts is NO LONGER loaded as a relation include. It is two
      // capped legs run AFTER the impersonation guard below — see
      // `scheduledPostLegs` and lib/campaigns/scheduled-post-window.ts.
      _count: {
        select: {
          scheduledPosts: true,
          // Count only live rows so the badge matches the filtered
          // connectedAccounts list above (a soft disconnect keeps the row).
          connectedAccounts: { where: { disconnectedAt: null } },
        },
      },
    },
  });

  if (!campaign) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND): a leader "viewing as" a member M may not
  // read the full pay config, connected-account identifiers, or scheduled content
  // of a campaign owned by ANOTHER brand M happens to belong to. Admit the
  // campaign iff its owning org === the org the "View as" session is bound to
  // (`scopeOrgId`) — brand tenant, or a standalone-master replica whose master
  // belongs to that org; the SAME "prefer brand relation, else master owner"
  // precedent the brandLogo fallback below (~:202) uses, unified into the one
  // canonical resolver. 404 (never reveal a foreign id exists), matching this
  // route's not-owned style. No-op when not impersonating → self-access is
  // byte-identical. `campaign` from the findFirst above carries userId/brandId/
  // masterCampaignId as scalars, exactly the tenant columns the guard reconciles.
  if (impersonating && !(await sessionControlsCampaign(scopeOrgId!, campaign))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  /**
   * The "Scheduled" stat tile used to be computed CLIENT-side as
   * `posts.filter(p => p.status === "SCHEDULED").length` over the `take: 20`
   * slice above — so the tile could never report more than 20, and on
   * production 2026-08-02 it read 20 for campaigns whose real scheduled count
   * was 67 and 70. A stat tile must count the WHOLE campaign; only the LIST is
   * paginated. Counted server-side through the one shared "really scheduled"
   * predicate (`lib/posts/really-scheduled-where.ts`) so this number cannot
   * drift from the planner's own Incomplete badge, or from the campaigns-list
   * card. Runs after the tenant guard above, so it can't be used to probe a
   * campaign the session may not read.
   */
  const scheduledPostCount = await prisma.scheduledPost.count({
    where: reallyScheduledWhere({ campaignId: campaign.id }),
  });

  /**
   * ── WHY THE POST LIST IS TWO LEGS AND NOT ONE `take: 20` (2026-08-02) ──
   *
   * It used to be a relation include: `orderBy: { scheduledAt: "desc" },
   * take: 20`. The page then dropped every FINISHED status from that slice
   * (app/campaigns/[id]/page.tsx). So the server picked rows by RECENCY and the
   * client kept rows by ACTIONABILITY — and `scheduledAt DESC` is exactly
   * backwards for actionability: an OVERDUE post has the OLDEST scheduledAt and
   * therefore sorts LAST, i.e. it is the first row the cap discards. Probe over
   * the old window: 15+ campaigns hid actionable rows, and 2 live campaigns
   * admitted ZERO actionable rows into the window while 11 and 1 existed —
   * those pages rendered "No scheduled posts found." on top of overdue work.
   *
   * Same class as the planner's 500-row window (94870ef5 / PR #1235), fixed the
   * same way: leg A spends the budget on ACTIONABLE rows, oldest-first so the
   * most overdue can never be the row that gets cut; leg B spends whatever is
   * left on finished rows, newest-first. The legs are merged back into the
   * route's ORIGINAL wire order (`scheduledAt DESC`, now with an `id` tiebreak)
   * so a campaign under the cap gets the list it always got.
   *
   * `scheduledPostsHidden` then makes the truncation audible: a display limit
   * must never read as a count. It counts ACTIONABLE rows only — finished rows
   * the page discards anyway are not "hidden" in any sense the user cares about.
   *
   * Runs AFTER the tenant guard for the same reason the count above does.
   */
  const scheduledPostInclude = {
    // The post owner's account-wide review-link kill switch. Selected
    // per post rather than assumed from the acting user: a campaign's
    // posts are not guaranteed to share one owner, and the gate must
    // read the actual post owner's setting, never the viewer's.
    user: { select: { reviewLinksDisabled: true } },
    // Reason 3 of the editor hold — a paid Ripple-pool edit still AVAILABLE or
    // CLAIMED. Required by `buildReviewLinkSurface`'s gate: that rail moves
    // neither `creativePhase` nor `editedVideoId`, so without this the share
    // box advertised a URL `resolveReviewLink` refuses as NOT_READY.
    plannedEditRequests: { select: EDIT_HOLD_REQUEST_SELECT },
    batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
    video: { select: { id: true, filename: true, storagePath: true, thumbnailPath: true } },
    targets: {
      // Reassignment escape (codex F3-r4): admit only targets whose
      // connectedAccount is STILL owned by the bound org under View-as, read
      // atomically via the relation predicate. `where: {}` off-impersonation
      // → byte-identical self-access. MUST be spread into BOTH legs — scoping
      // one and not the other leaks a foreign org's target handles.
      where: accountScopeWhere ? { connectedAccount: accountScopeWhere } : {},
      include: {
        connectedAccount: { select: { platform: true, username: true } },
      },
    },
  } satisfies Prisma.ScheduledPostInclude;

  const finishedStatuses = [
    ...CAMPAIGN_FINISHED_POST_STATUSES,
  ] as PostStatus[];

  const [actionablePosts, actionableTotal] = await Promise.all([
    prisma.scheduledPost.findMany({
      where: { campaignId: campaign.id, status: { notIn: finishedStatuses } },
      // Oldest first = most overdue first. The cap now falls on the LEAST
      // urgent actionable row instead of the most urgent one.
      orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
      take: CAMPAIGN_SCHEDULED_POSTS_ROW_CAP,
      include: scheduledPostInclude,
    }),
    prisma.scheduledPost.count({
      where: { campaignId: campaign.id, status: { notIn: finishedStatuses } },
    }),
  ]);

  const finishedBudget =
    CAMPAIGN_SCHEDULED_POSTS_ROW_CAP - actionablePosts.length;
  const finishedPosts =
    finishedBudget > 0
      ? await prisma.scheduledPost.findMany({
          where: { campaignId: campaign.id, status: { in: finishedStatuses } },
          orderBy: [{ scheduledAt: "desc" }, { id: "asc" }],
          take: finishedBudget,
          include: scheduledPostInclude,
        })
      : [];

  const windowedPosts = [...actionablePosts, ...finishedPosts].sort(
    compareCampaignPostWireOrder,
  );
  const scheduledPostsHidden = Math.max(
    0,
    actionableTotal - actionablePosts.length,
  );

  // Use public proxy URLs for video thumbnails (bucket is public, no signed URLs needed)
  const postsWithThumbnails = windowedPosts.map((post) => {
    const thumbnailUrl = post.video?.thumbnailPath
      ? getPublicUrlSafe(post.video.thumbnailPath)
      : null;
    return {
      ...post,
      // Purely derived from columns already loaded above — no query, and
      // emphatically no mint. `null` for every post that may not have a
      // public link, so the card renders nothing for it.
      reviewLink: buildReviewLinkSurface({
        videoId: post.videoId,
        autoFeedbackOverride: post.autoFeedbackOverride,
        ownerLinksDisabled: post.user?.reviewLinksDisabled ?? false,
        creativePhase: post.creativePhase,
        editClaimDueAt: post.editClaimDueAt, editDeliveryDueAt: post.editDeliveryDueAt,
        editedVideoId: post.editedVideoId,
        plannedEditRequests: post.plannedEditRequests,
        batchEditRequest: post.batchEditRequest,
        // The deal is the post's campaign: its row (with brand.orgType) is the
        // approval rule's campaign input.
        creatorRequireApproval: post.creatorRequireApproval,
        campaign,
        reviewPublicId: post.reviewPublicId,
        reviewLinkExpiresAt: post.reviewLinkExpiresAt,
        reviewLinkRevokedAt: post.reviewLinkRevokedAt,
      }),
      // `user` was selected only to feed the gate above — it is an account
      // setting belonging to the post's owner, not page data. Drop it.
      user: undefined,
      // The derived `reviewLink` is the only form of the link the client
      // needs; the raw bearer token must not also ride along in the spread.
      ...REVIEW_LINK_RAW_COLUMNS,
      video: post.video
        ? { id: post.video.id, filename: post.video.filename, thumbnailUrl }
        : post.video,
      // Named so the campaign list pill can read it. `...post` already
      // carries the scalar today; this line is the contract the page
      // and the source-pin test both depend on.
      publishHandoff: post.publishHandoff,
    };
  });

  // The campaign's OWN logo (Campaign.logo — a Supabase storage path set in the
  // admin campaigns editor and propagated to replicas). This is the most
  // specific brand mark for the campaign, so the creator-facing header prefers
  // it over the sponsoring brand's generic logo. Resolved to a renderable URL
  // (signed storage URL or passthrough https); null-safe. Scoped to the acting
  // user's own campaign (the findFirst above), so no cross-tenant URL leaks.
  const campaignLogoUrl = await resolveDisplayImage(campaign.logo);
  // Compute cookie status fields for connected accounts. paymentPerVideo is a
  // Decimal money column — serialize to a plain number (audit P1-8).
  // Sponsoring brand's logo → renderable URL (signed storage URL or passthrough
  // https). Null-safe: no brand / no logo / signing failure → null, and the
  // creator-facing header falls back to a generated monogram.
  let brandLogoUrl = await resolveDisplayImage(campaign.brand?.brandLogo);
  let brandLogoName: string | null =
    campaign.brand?.brandName ?? campaign.brand?.name ?? null;
  // COMMUNITY-PROGRAM campaigns are STANDALONE-master replicas: brandId is null
  // (communities own campaigns as standalone masters, not brand-linked), so
  // campaign.brand is null and its logo can't resolve above. Fall back to the
  // master campaign's OWNING ORG — a BRAND-role User (the community) whose
  // uploaded logo lives on brandLogo. One extra query, only when the primary
  // logo is missing AND a master link exists. Money-safe: logo + name only.
  if (!brandLogoUrl && campaign.masterCampaignId) {
    const master = await prisma.campaign.findUnique({
      where: { id: campaign.masterCampaignId },
      select: {
        name: true,
        // Prefer the brand relation (brand-linked master); else the master's
        // owner (the community org that created the program).
        brand: { select: { brandLogo: true, brandName: true } },
        user: { select: { brandLogo: true, brandName: true } },
      },
    });
    const ownerLogo = master?.brand?.brandLogo ?? master?.user?.brandLogo ?? null;
    const ownerName =
      master?.brand?.brandName ?? master?.user?.brandName ?? master?.name ?? null;
    brandLogoUrl = await resolveDisplayImage(ownerLogo);
    if (!brandLogoName) brandLogoName = ownerName;
  }
  // budgetCap is the OWNING ORG's own financial-planning number. Owner
  // 2026-07-23 (widening #981): "budget cap is a brand campaign type thing
  // it shouldn't appear on open campaigns or campaigns you create yourself...
  // budget cap is for brands" — it must not appear on ANY creator-side
  // campaign surface (self-created, community replica, brand replica), only
  // on ORG-side surfaces (brand/community org campaign MANAGEMENT). This
  // route is ownership-scoped (`where: { id, userId: userId! }`), so the only
  // row it can ever return that genuinely belongs to an org — as opposed to a
  // creator's copy of one — is the org's own MASTER row itself
  // (`campaign.isMaster`; masters are created with `userId === brandId`, the
  // org's own account — see app/api/admin/campaigns/route.ts). EVERY other
  // row (a self-serve campaign, a COMMUNITY-org replica, or a brand-sponsored
  // replica) is creator-owned regardless of brandId/orgType, so budgetCap is
  // omitted from all of them. Gated on ROW OWNERSHIP (isMaster), not campaign
  // "type" (brandId/orgType) — a dual-account org login reading/patching
  // their OWN master through this same generic route must still see their
  // own planning number; `isBrandSponsoredReplica` alone can't tell that case
  // apart from a brand-sponsored replica (both carry brandId + a non-COMMUNITY
  // orgType). Destructure it OFF the raw `campaign` spread below so a
  // creator-side response omits the key entirely instead of leaking the raw
  // Decimal (or a computed value) through `...campaign`.
  const { budgetCap: rawBudgetCap, ...campaignWithoutBudgetCap } = campaign;
  const sponsored = isBrandSponsoredReplica(campaign);
  const isOrgOwnedRow = campaign.isMaster === true;
  // ⛳ S4: the converted-deal prompt ("Boosted posting has ended. Connect your
  // own accounts to keep posting.") shows until this deal has its own account.
  const boostEnded = (await loadBoostEndedIds([campaign])).has(campaign.id);
  const enrichedCampaign = {
    ...campaignWithoutBudgetCap,
    boostEnded,
    campaignLogoUrl,
    brandLogoUrl,
    brandLogoName,
    // Discriminator the creator-facing page uses to decide whether the
    // brand-controlled fields (name/hashtags/daily/pay) are editable. A
    // COMMUNITY-org replica is creator-owned → editable; a real brand replica is
    // locked. Mirrors the PATCH strip so the UI and server agree. Unrelated to
    // the budgetCap ownership gate above (that one widens to self-serve +
    // COMMUNITY too; this one still only covers the brand-controlled fields).
    brandSponsored: sponsored,
    brand: campaign.brand,
    paymentPerVideo: toNumOrNull(campaign.paymentPerVideo),
    cpmRate: toNumOrNull(campaign.cpmRate),
    ...(isOrgOwnedRow ? { budgetCap: toNumOrNull(rawBudgetCap) } : {}),
    scheduledPosts: postsWithThumbnails,
    // Whole-campaign count for the "Scheduled" stat tile — NOT derivable from
    // the paginated `scheduledPosts` slice above (see the count's docblock).
    scheduledPostCount,
    // ACTIONABLE rows the window could not return (0 when nothing was cut).
    // The page renders it as "N hidden" beside the list's count badge, so the
    // display limit can never again be mistaken for the total.
    scheduledPostsHidden,
    connectedAccounts: campaign.connectedAccounts.map((a) => {
      // Strip the raw needsReauthAt / cookieLinkedAt / cookieExpiresAt timestamps
      // before sending to the client — they ONLY drive the computed tokenExpired
      // / cookieLinked / cookieExpired booleans below; the response contract
      // exposes the derived status, never the raw lifecycle metadata (codex F4
      // round-2: the prior `...rest` spread leaked both cookie timestamps, the
      // same class as the PATCH leak, and the shared forbidden-field sentinel now
      // classifies both as never-serialize). Mirrors app/api/accounts/route.ts.
      const { needsReauthAt, cookieLinkedAt, cookieExpiresAt, swelloAccountMapping, providerAccountId, ...rest } = a;
      // Display marker for a boosted handle. Safety stays on the token
      // (hasApiRail / FORBIDDEN_SELECT). accessToken is never selected here.
      const partnerManaged = a.provider === "PARTNER";
      return {
        ...rest,
        partnerManaged,
        boostedFacebookCrosspost: partnerInstagramFacebookDefault(a, campaign.boostedFacebookCrosspost),
        swelloFacebookLinked: facebookCapability(a, campaign),
        swelloTrialReelAvailable: trialReelAvailable(a, campaign),
        // TikTok access tokens expire every 24h. Normally the worker refreshes
        // them via the refresh token; if it can't (refresh token revoked, app
        // un-authorized, etc.) the access token stays expired and posting will
        // fail. Surface that honestly so users can reconnect — for TikTok we
        // give a 24h grace window past expiry (one refresh cycle) before
        // flagging, so transient gaps don't alarm.
        // POST_FOR_ME accounts: PFM handles routine refresh transparently —
        // our tokenExpiresAt is null and meaningless, so tokenExpired instead
        // reflects needsReauthAt, stamped by the worker publish path when it
        // classifies a HARD provider-credential failure PFM's refresh can't
        // recover from (dead refresh token, revoked permission, invalidated
        // session — health-sweep #40).
        tokenExpired: isAccountTokenExpired({ ...a, needsReauthAt }),
        // A TikTok account still on Post for Me's legacy `tiktok` connection,
        // AND the reconnect prompt is switched on. NOT a health signal: the
        // credential is fine. See lib/providers/pfm-tiktok-business.ts.
        needsTikTokBusinessReconnect: needsTikTokBusinessReconnect(a),
        tokenExpiresInDays:
          partnerManaged || a.provider === "POST_FOR_ME"
            ? null
            : a.tokenExpiresAt
              ? differenceInDays(a.tokenExpiresAt, new Date())
              : null,
        cookieLinked: !!cookieLinkedAt,
        cookieExpired: cookieExpiresAt
          ? isBefore(cookieExpiresAt, new Date())
          : false,
        cookieExpiresInDays: cookieExpiresAt
          ? differenceInDays(cookieExpiresAt, new Date())
          : null,
      };
    }),
  };

  return NextResponse.json(enrichedCampaign);
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // This writes campaign pay config (paymentPerVideo/cpmRate/budgetCap/etc)
  // — real money.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { id } = await params;
  const body = await req.json();

  try {
    // The validation, the brand + budgetCap strips, the COMBINED_FLAT guard,
    // the write and the Drive times sync: lib/campaigns/deal-write.ts, the
    // same path a coach's edit of this creator's deal takes.
    const result = await applyCreatorDealPatch({ ownerUserId: userId!, campaignId: id, body });
    switch (result.kind) {
      case "not-found":
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      case "invalid":
        return NextResponse.json({ error: result.error }, { status: 400 });
      case "name-taken":
        // Same sentence as the coach's edit (lib/org/member-deal-edit.ts).
        return NextResponse.json({ error: DEAL_NAME_TAKEN_MESSAGE }, { status: 409 });
      case "conflict":
        // Only a compare-and-set loses; this PATCH sends none. Kept total.
        return NextResponse.json({ error: result.message }, { status: 409 });
    }

    const { campaign: updated, isOrgOwnedRow } = result;
    // Serialize the Decimal money columns to plain numbers (audit P1-8).
    // budgetCap: same ownership omission as GET (isOrgOwnedRow) — a
    // creator-owned campaign's PATCH response (e.g. saving `notes`, the one
    // field a joiner may set) must not hand the org's planning number back to
    // the creator's Network tab even though the write itself was already
    // stripped. Destructure it OFF `updated` so the `...updated` spread can't
    // leak the raw Decimal through.
    const { budgetCap: rawUpdatedBudgetCap, ...updatedWithoutBudgetCap } = updated;
    return NextResponse.json({
      ...updatedWithoutBudgetCap,
      connectedAccounts: updated.connectedAccounts.map(({ swelloAccountMapping, providerAccountId, ...account }) => ({
        ...account,
        boostedFacebookCrosspost: partnerInstagramFacebookDefault(account, updated.boostedFacebookCrosspost),
        swelloFacebookLinked: facebookCapability({ ...account, swelloAccountMapping, providerAccountId }, updated),
        swelloTrialReelAvailable: trialReelAvailable({ ...account, swelloAccountMapping, providerAccountId }, updated),
      })),
      paymentPerVideo: toNumOrNull(updated.paymentPerVideo),
      cpmRate: toNumOrNull(updated.cpmRate),
      ...(isOrgOwnedRow ? { budgetCap: toNumOrNull(rawUpdatedBudgetCap) } : {}),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Update failed";
    console.error("[Campaign PATCH] Update failed:", msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Brand campaigns can only be removed by the brand owner from their
  // dashboard (which removes the BrandMembership and cleans up the creator's
  // copy). Creators are never allowed to delete their copy directly.
  if (campaign.brandId) {
    return NextResponse.json(
      {
        error:
          "Brand UGC deals can only be removed by the brand. Ask the brand to remove you from their creators list.",
      },
      { status: 403 },
    );
  }

  // Guard: prevent deletion if posts are actively being published. This is the
  // pre-flight half of the campaign-delete TOCTOU defence — the worker /
  // retry-target paths flip a target to PUBLISHING before calling the platform
  // API, so a campaign with any in-flight work is visible here and refused.
  //   - ScheduledPost.status in [SCHEDULED, PUBLISHING, PENDING_APPROVAL]
  //     covers normal scheduled posts and posts mid-publish.
  //   - A PostTarget in PUBLISHING covers a single-target retry whose parent
  //     post is FAILED / PARTIALLY_PUBLISHED (statuses NOT in the list above):
  //     the retry route claims the target → PUBLISHING but never flips the
  //     parent post, so without this second check the retry would be invisible
  //     to the pre-flight and dissolution could race it.
  const [activePosts, inFlightTargets] = await Promise.all([
    prisma.scheduledPost.count({
      where: {
        campaignId: id,
        status: { in: ["SCHEDULED", "PUBLISHING", "PENDING_APPROVAL"] },
      },
    }),
    prisma.postTarget.count({
      where: {
        status: "PUBLISHING",
        scheduledPost: { campaignId: id },
      },
    }),
  ]);
  if (activePosts > 0 || inFlightTargets > 0) {
    const total = activePosts + inFlightTargets;
    return NextResponse.json(
      { error: `Cannot delete UGC deal with ${total} active post(s) or in-flight retry. Cancel or wait for them to finish first.` },
      { status: 409 }
    );
  }

  // Graceful dissolution (audit cross P1-6): inside one transaction, delete
  // the campaign's synced PlatformPosts (+ their earnings + UnifiedVideoLinks),
  // detach — not delete — its ConnectedAccounts so they stay reattachable,
  // dissolve any UnifiedVideo group that drops below 2 links, then delete the
  // campaign. A plain delete would orphan those posts and mis-attribute their
  // earnings if the account were later moved to another campaign.
  try {
    const result = await dissolveCampaign(id);
    return NextResponse.json({ success: true, ...result });
  } catch (err: unknown) {
    // dissolveCampaign aborts with CampaignDeleteBlockedError if it detects a
    // target publishing right now (campaign-delete TOCTOU defence) — surface
    // that as a 409, distinct from a genuine 500.
    if (err instanceof CampaignDeleteBlockedError) {
      return NextResponse.json(
        {
          error:
            "Cannot delete UGC deal: a post is being published right now. Wait for it to finish, then try again.",
        },
        { status: 409 },
      );
    }
    const msg = err instanceof Error ? err.message : "Delete failed";
    console.error("[Campaign DELETE] Dissolution failed:", msg);
    return NextResponse.json({ error: "Failed to delete UGC deal" }, { status: 500 });
  }
}
