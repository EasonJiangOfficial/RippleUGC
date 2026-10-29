/**
 * GET  /api/campaigns — list all campaigns with their linked accounts (for sidebar)
 * POST /api/campaigns — create a new campaign
 */
import { loadBoostEndedIds } from "@/lib/campaign/boost-ended";
import { boostedUncoveredReason, loadBoostedCoverageForUser } from "@/lib/plan/boosted-coverage";
import { NextRequest, NextResponse } from "next/server";
import { countHashtags, MAX_HASHTAGS } from "@/lib/hashtags";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community";
import { filterSessionControlledCampaigns } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { canCreateCampaign, incrementCampaignUsage } from "@/lib/plan";
import { requireNonEmptyString } from "@/lib/guards";
import { toNumOrNull } from "@/lib/money";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { isSponsoredCampaignCard } from "@/lib/campaigns/sponsored-click";
import {
  isCreatorScopedCampaign,
  plannableCampaignWhere,
} from "@/lib/campaigns/creator-scope";
import { reallyScheduledWhere } from "@/lib/posts/really-scheduled-where";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { isAccountTokenExpired } from "@/lib/accounts/token-expired";
import { partnerInstagramFacebookDefault } from "@/lib/connected-account/boosted-facebook-crosspost";
import { loadSwelloTikTokDefaultsAvailability, loadSwelloYouTubeDefaultsAvailability, loadSwelloInstagramAvailability, loadSwelloLinkStates } from "@/lib/swello/account-capability";

const createSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(500).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color")
    .optional(),
  defaultHashtags: z.string().max(2200).optional().refine(
    (val) => !val || countHashtags(val) <= MAX_HASHTAGS,
    { message: "Maximum 5 hashtags allowed" }
  ),
});

export async function GET(req: NextRequest) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  // `?archived=1` returns the soft-archived (deactivated) campaigns for the
  // read-only archive view — their posts/views/earnings stay intact. The
  // default (active) list still hides archived campaigns from the sidebar /
  // pickers; archived ones are surfaced only on the dedicated archive view.
  const archived = req.nextUrl.searchParams.get("archived") === "1";
  // Opt-in (nav restructuring): the creator campaigns-page fetch
  // (components/campaigns/CampaignsPageContent.tsx) passes this so the
  // server stops returning COMMUNITY-org campaigns to that surface —
  // communities are reachable exclusively through the Sidebar's Communities
  // section now. Every other GET /api/campaigns consumer (post planner,
  // finances, accounts, onboarding, …) omits the param and is unaffected.
  const excludeCommunities =
    req.nextUrl.searchParams.get("excludeCommunities") === "1";

  const campaigns = await prisma.campaign.findMany({
    // ⛳ THE AUTHORITATIVE ROW SET for "a deal a creator may plan against",
    // shared verbatim with every write door (see `plannableCampaignWhere`). It
    // drops isMaster rows — admin-owned group TEMPLATES, never a creator's
    // working campaign (owner report 2026-07-02) — and archived rows.
    where: plannableCampaignWhere(userId!, archived),
    orderBy: archived ? { archivedAt: "desc" } : { createdAt: "asc" },
    include: {
      connectedAccounts: {
        // Exclude soft-disconnected rows (a disconnect keeps the row, setting
        // disconnectedAt) so the campaigns list can't show a disconnected
        // account as connected — matches app/api/accounts/route.ts and the
        // campaign-detail GET.
        where: { disconnectedAt: null },
        select: {
          id: true,
          platform: true,
          username: true,
          tokenExpiresAt: true,
          // Needed client-side to decide PFM-vs-direct: only the direct
          // YouTube path (provider === "YOUTUBE_DIRECT") honors categoryId.
          provider: true,
          // Credential health. Stripped from the response below — it only
          // feeds the computed `tokenExpired` boolean the composer filters on.
          needsReauthAt: true,
        },
        orderBy: { createdAt: "asc" },
      },
      brand: {
        select: {
          id: true,
          brandName: true,
          // The Inspiration deal label's fallback when `brandName` is unset
          // (lib/inspiration/campaign-selector.ts, same as the brand-deal list).
          name: true,
          brandLogo: true,
          brandColors: true,
          // Org sub-type drives client categorization (Communities vs Partnered
          // Brands) and community click-through. COMMUNITY → community section.
          orgType: true,
        },
      },
      // Drive watch-folder flag ("Drive fills your plan"): the planner's
      // "Awaiting video" chip says the slot fills automatically from Drive
      // when the campaign has an ACTIVE watch folder. `isActive` is the
      // entire surface that leaves the server here — no tokens, no folder
      // ids, no schedule config.
      //
      // `folderName` (added 2026-08-02, removed 2026-08-03) fed the Auto
      // Poster header's "Edit Drive · <folder>" button label. D13 deleted
      // that button (folded into the accounts modal instead), and nothing
      // else read the name off THIS list — `DriveAutoPostSettings` is
      // self-contained and fetches its own `/api/campaigns/:id/drive-watch`
      // for the folder name — so the field came out with it.
      driveWatchFolders: {
        select: { isActive: true },
      },
      _count: {
        select: {
          // "N scheduled posts" on the campaign card. Routed through the ONE
          // shared definition of "really scheduled" (PR #1195's
          // `isTargetlessIncomplete`, mirrored for Prisma in
          // lib/posts/really-scheduled-where.ts) so the card can never claim a
          // row the planner is simultaneously drawing an "Incomplete" badge
          // on. Near-no-op in today's data by design — the point is that the
          // definition now lives in one place instead of being re-spelled
          // `status: "SCHEDULED"` at every counting surface.
          scheduledPosts: { where: reallyScheduledWhere() },
        },
      },
    },
  });

  // Dual-account F1: a brand org's ROOT program campaign has userId === brandId
  // (the brand is both owner and brand). For an `isCreatorEnabled` brand/community
  // owner the acting userId IS the brand id, so that org-root row would otherwise
  // surface here as a "personal" creator campaign (and become schedulable/payable).
  // Exclude it with the ONE canonical predicate. No-op for pure creators (they
  // never own a campaign whose brandId === their own userId) and non-enabled orgs
  // (walled off from the creator surface entirely). Filtered in JS — not the
  // Prisma `where` — because the discriminator compares two columns (userId vs
  // brandId), which a single findMany filter can't express; this list has no
  // pagination cap so post-filtering is exact.
  const ownCreatorCampaigns = campaigns.filter(isCreatorScopedCampaign);

  // Impersonation scope (TENANT-BOUND): when a leader "views as" a member M who
  // also belongs to another brand B, M's OTHER-brand campaigns must NOT leak to
  // the leader. Keep only campaigns OWNED by the org the "View as" session is
  // bound to (`scopeOrgId`) — brand-linked rows whose brandId matches, plus
  // standalone-master replicas (brandId null) whose master belongs to that org.
  // No-op when not impersonating, so a normal creator's self-access is
  // byte-identical.
  const creatorCampaigns = impersonating
    ? await filterSessionControlledCampaigns(scopeOrgId!, ownCreatorCampaigns)
    : ownCreatorCampaigns;

  // Communities-page-scoped filter (see excludeCommunities above): drop
  // campaigns whose owning brand org is COMMUNITY. No-op (default) for every
  // consumer that doesn't pass the flag.
  const scopedCampaigns = excludeCommunities
    ? creatorCampaigns.filter((c) => c.brand?.orgType !== COMMUNITY_ORG_TYPE)
    : creatorCampaigns;

  // paymentPerVideo is a Decimal money column — a raw Decimal JSON-stringifies
  // to a quoted string and breaks clients that expect a number (audit P1-8).
  //
  // logoUrl: the campaign's OWN logo (Campaign.logo — a Supabase storage path
  // set in the admin campaigns editor, propagated to replicas) resolved to a
  // renderable URL so the creator-facing card can show the brand mark instead
  // of the color dot. The admin GET is admin-only, so the card can't fetch the
  // logo itself — we sign it here. Signing is scoped to the acting user's OWN
  // campaigns (the findMany above is `where: { userId }`), so no cross-tenant
  // signed URL ever leaks. Null-safe: no logo / signing failure → null and the
  // card falls back to the color dot. Signed in parallel to keep the list fast.
  const swelloDefaults = await loadSwelloTikTokDefaultsAvailability(userId!, scopedCampaigns.flatMap(c => c.connectedAccounts.filter(a => a.platform === "TIKTOK" && a.provider === "PARTNER").map(a => ({ id: a.id, campaignId: c.id }))));
  const swelloYouTubeDefaults = await loadSwelloYouTubeDefaultsAvailability(userId!, scopedCampaigns.flatMap(c => c.connectedAccounts.filter(a => a.platform === "YOUTUBE" && a.provider === "PARTNER").map(a => ({ id: a.id, campaignId: c.id }))));
  const swelloInstagram = await loadSwelloInstagramAvailability(userId!, scopedCampaigns.flatMap(c => c.connectedAccounts.filter(a => a.platform === "INSTAGRAM" && a.provider === "PARTNER").map(a => ({ id: a.id, campaignId: c.id }))));
  // Why a partner account is unavailable, so the composer names the real
  // reason (never linked to the posting partner vs not activated yet).
  const swelloLinkStates = await loadSwelloLinkStates(userId!, scopedCampaigns.flatMap(c => c.connectedAccounts.filter(a => a.provider === "PARTNER").map(a => a.id)));
  // ⛳ OWNER 2026-10-19: may a NEW Boosted post go out on each boosted deal?
  // One read for the whole list, through the same predicate every door uses,
  // so the composer can say why Boosted posting is unavailable on a deal.
  const boostedCoverage = scopedCampaigns.some((c) => c.fulfilment === "BOOSTED")
    ? await loadBoostedCoverageForUser(userId!)
    : null;
  // ⛳ S4: a converted deal (boosted before 2026-10-21, NORMAL now) shows the
  // "Boosted posting has ended" prompt until it has an account of its own.
  const boostEndedIds = await loadBoostEndedIds(scopedCampaigns);
  const serialized = await Promise.all(
    scopedCampaigns.map(async (c) => ({
      ...c,
      driveWatchFolder: (c.driveWatchFolders ?? []).length ? { isActive: (c.driveWatchFolders ?? []).some(folder => folder.isActive) } : null,
      driveWatchFolders: undefined,
      boostEnded: boostEndedIds.has(c.id),
      boostedPostingCovered:
        c.fulfilment === "BOOSTED" ? (boostedCoverage?.covered.has(c.id) ?? false) : null,
      // Why not (the plan, or an unpaid monthly charge): picks the sentence.
      boostedPostingUncoveredReason:
        c.fulfilment === "BOOSTED" ? boostedUncoveredReason(boostedCoverage, c.id) : null,
      // The composer picks publishing targets off THIS list, so it has to be
      // told which of them can actually publish. It used to filter on
      // `tokenExpiresAt` alone, which is NULL on every Post for Me row — a
      // filter that excluded nothing, ever, while the accounts page two clicks
      // away showed the same account as "Needs Reconnect". Both real reasons
      // an account is dead are computed here, on the server, because the
      // cutover reads server-only env (NON_ADMIN_PROVIDER) the client cannot
      // see. Same two predicates the accounts page uses — no third notion.
      connectedAccounts: c.connectedAccounts.map(({ needsReauthAt, ...a }) => ({
        ...a,
        tokenExpired: isAccountTokenExpired({ ...a, needsReauthAt }),
        // Deal-level Facebook cross-post default, on partner Instagram rows only.
        boostedFacebookCrosspost: partnerInstagramFacebookDefault(a, c.boostedFacebookCrosspost),
        swelloTikTokDefaultsAvailable: swelloDefaults.has(a.id),
        swelloYouTubeDefaultsAvailable: swelloYouTubeDefaults.has(a.id),
        swelloInstagramAvailable: swelloInstagram.instagram.has(a.id),
        swelloFacebookCrosspostAvailable: swelloInstagram.facebook.has(a.id),
        swelloTrialReelAvailable: swelloInstagram.trialReel.has(a.id),
        swelloLinkState: swelloLinkStates.get(a.id) ?? null,
      })),
      paymentPerVideo: toNumOrNull(c.paymentPerVideo),
      logoUrl: await resolveDisplayImage(c.logo),
      isSponsored: isSponsoredCampaignCard(c),
    })),
  );
  return NextResponse.json(serialized);
}

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await parseJsonBody(req);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const {
    name,
    description,
    color,
    ...rest
  } = parsed.data;

  requireNonEmptyString(name, 'UGC deal name');

  // Check plan limits
  const planCheck = await canCreateCampaign(userId!);
  if (!planCheck.allowed) {
    return NextResponse.json({ error: planCheck.reason, upgradeRequired: true }, { status: 403 });
  }

  // Only ACTIVE campaigns count for the name-conflict check. Soft-archived
  // campaigns remain in the table but are hidden and excluded from the plan
  // cap, so a creator with headroom may reuse an archived campaign's name for
  // a new active one. (The DB enforces this too via a PARTIAL unique index on
  // (userId, name) WHERE archivedAt IS NULL — see schema + migration
  // 20260608110000_campaign_active_name_unique.)
  const existing = await prisma.campaign.findFirst({
    where: { userId: userId!, name, archivedAt: null },
    select: { id: true },
  });
  if (existing) {
    return NextResponse.json(
      { error: "A UGC deal with that name already exists" },
      { status: 409 }
    );
  }

  const campaign = await prisma.campaign.create({
    data: {
      userId: userId!,
      name,
      description,
      color,
      ...rest,
    },
    // A bare `include: { connectedAccounts: true }` serializes EVERY
    // ConnectedAccount column into this browser-facing response — the
    // AES-256-GCM ciphertexts (accessToken / refreshToken / pageAccessToken /
    // browserCookies), the residential proxyUrl, the anti-detection
    // fingerprintSeed, and the raw cookie / re-auth lifecycle timestamps. A
    // just-created campaign has zero linked accounts, so today this array is
    // empty, but the bare include is a latent token-leak footgun that violates
    // the forbidden-response-fields contract. Narrow to the response-safe
    // projection the GET handler uses (id / platform / username /
    // tokenExpiresAt / provider) — the only account fields any client surface
    // reads. The create-campaign wizard consumer (parseWizardCampaign) ignores
    // connectedAccounts entirely, so no field the UI needs is lost.
    include: {
      // LIVE accounts only. A cross-provider reconnect soft-retires the
      // superseded row but now KEEPS its `campaignId` (the pay cycle needs the
      // link — see lib/accounts/retire-superseded.ts), so `campaignId` alone no
      // longer implies "live". Without this the creator sees one handle twice.
      connectedAccounts: {
        where: { disconnectedAt: null },
        select: {
          id: true,
          platform: true,
          username: true,
          tokenExpiresAt: true,
          provider: true,
        },
      },
    },
  });

  await incrementCampaignUsage(userId!);
  // Serialize the Decimal paymentPerVideo to a plain number (audit P1-8).
  return NextResponse.json(
    { ...campaign, paymentPerVideo: toNumOrNull(campaign.paymentPerVideo) },
    { status: 201 },
  );
}

/**
 * ⚠️ Wrapped in an arrow with a REQUIRED param, not exported directly.
 *
 * withJsonErrorBoundary returns `(req?: Request, ctx?: Ctx)` — an OPTIONAL
 * first argument, because ~530 test call sites invoke handlers with no
 * request. Next requires a route export whose first param is
 * `Request | NextRequest`, so exporting the wrapper directly fails TS2344 in
 * the generated `.next/dev/types` the moment the dev server compiles this
 * route. This arrow restores the arity Next demands without changing the
 * shared wrapper or the tests that rely on its tolerance.
 *
 * ⚠️ ALL 176 boundary-wrapped routes share this latent defect; it only
 * surfaces for routes a dev server has actually compiled, which is why it
 * appears at random. Fixing it properly at the wrapper is its own unit.
 */
const campaignsPost = withJsonErrorBoundary("campaigns POST", postHandler);
export const POST = (req: NextRequest): Promise<NextResponse> => campaignsPost(req);
