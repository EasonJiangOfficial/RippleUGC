/**
 * VA approval queue — the read model for `/va/approvals` (Ultra Inc 4, plan §3
 * Phase 1). Lists every held post (PENDING_APPROVAL) of the creators assigned to
 * the acting VA.
 *
 * PRODUCT MODEL (owner): the Ultra tier is Ripple's own creator offer, unrelated
 * to brands — the VA approves an assigned creator's posts whether or not they're
 * brand-sponsored (the creator only films; the VA + editors handle the rest). So
 * the queue is scoped by ROSTER, not by brand shape: any held, editor-finished
 * cut of an assigned creator appears. Each row carries `isBrandSponsored` so the
 * card can render the brand affordances (send-to-brand, brand chip, contact note)
 * ONLY for genuine brand-sponsored posts and drop them for the creator's own /
 * community posts.
 *
 * SECURITY / IDOR: the query is scoped to `userId ∈ creatorIds` (the exact
 * assignment set from requireVa). An empty scope returns [] without touching
 * the DB (mirrors getVaPlanner) so a not-yet-assigned VA leaks nothing.
 *
 * MONEY-FREE by field whitelist: only platform + @handle, caption, campaign /
 * brand label, the per-campaign brand-contact note, and a short-lived signed
 * video URL are exposed. NO pay / tokens / hashtags / earnings — ever.
 */
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";
import {
  MANAGED_CREATOR_WHERE,
  MANAGED_FULFILMENT_SELECT,
  isVaManagedFulfilmentActive,
} from "@/lib/va/managed-creator";

/** Signed-URL TTL for the preview + the shareable "send to brand" link (10 min). */
const PREVIEW_TTL_SECONDS = 600;

/** Cap the list so a runaway roster can't build an unbounded response. */
const MAX_ROWS = 200;

export interface VaApprovalPlatformTarget {
  readonly platform: string;
  readonly username: string | null;
}

export interface VaApprovalQueueRow {
  readonly id: string;
  readonly caption: string | null;
  readonly scheduledAt: string;
  readonly createdAt: string;
  /** Stamped when the VA marks the cut sent to the brand (accountability). */
  readonly vaSentToBrandAt: string | null;
  /** Stamped when the VA records the brand's decision. */
  readonly vaDecidedAt: string | null;
  readonly student: { readonly id: string; readonly name: string | null };
  /**
   * True only for a genuine brand-sponsored post (brandId set + non-COMMUNITY
   * brand — the same predicate the dispatch/roster seams use). The VA card keys
   * its brand affordances (send-to-brand, brand chip, contact note) off this so
   * a creator's own / community post shows the VA's OWN-decision surface instead.
   */
  readonly isBrandSponsored: boolean;
  /** True when Approve will debit the creator's boosted credits. */
  readonly premiumRail?: boolean;
  readonly campaign: {
    readonly id: string;
    readonly name: string;
    readonly brandName: string | null;
    readonly brandContactNote: string | null;
  } | null;
  readonly video: {
    readonly id: string;
    readonly filename: string | null;
    readonly videoUrl: string | null;
  } | null;
  readonly platforms: readonly VaApprovalPlatformTarget[];
}

interface RawTarget {
  readonly connectedAccount: { readonly platform: string; readonly username: string | null } | null;
}

/** De-duplicate targets to one glyph per (platform, @handle). */
function dedupePlatforms(targets: readonly RawTarget[]): VaApprovalPlatformTarget[] {
  const seen = new Set<string>();
  const out: VaApprovalPlatformTarget[] = [];
  for (const t of targets) {
    const acct = t.connectedAccount;
    if (!acct) continue;
    const key = `${acct.platform}:${acct.username ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ platform: acct.platform, username: acct.username });
  }
  return out;
}

export async function getVaApprovalQueue(
  creatorIds: readonly string[],
): Promise<VaApprovalQueueRow[]> {
  if (creatorIds.length === 0) return [];

  const rows = await prisma.scheduledPost.findMany({
    where: {
      status: "PENDING_APPROVAL",
      // FOOTAGE-READINESS GATE: only a brand-ready cut belongs in the queue. A
      // post sent back to editing via NEEDS_CHANGES flips to creativePhase
      // EDITING / editorState reset while status stays PENDING_APPROVAL — those
      // must drop OUT so a VA can't approve/send the stale cut mid-revision. The
      // editor re-import restores creativePhase FEEDBACK + editorState DONE
      // (the same precondition planFootageTransition's REQUEST_REVISION checks),
      // at which point it re-enters the queue. String literals to avoid
      // depending on the generated enum type (FEEDBACK is a CreativePhase value;
      // DONE is an editorState value).
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      // ROSTER-scoped only — staff fulfilment is a MEMBERSHIP question, so the
      // VA sees EVERY held post of their assigned creators, brand-sponsored or
      // not (the old `campaign: { brandId, brand.orgType }` brand filter is
      // retired; `isBrandSponsored` per row drives the card's brand affordances).
      userId: { in: [...creatorIds] },
      // DEFENSE-IN-DEPTH membership fence. This used to be a plan fence
      // (`user: { plan: ULTRA }`) whose stated job was dropping a creator who
      // had since fallen off the tier while a stale VaAssignment persisted. Spec
      // Q17 deleted that tier, and the fence is re-expressed against the roster
      // itself — which is what the entry above already scopes by, so this is a
      // pure belt-and-suspenders check against a caller passing a stale
      // `creatorIds` set. See lib/va/managed-creator.ts for why membership, not
      // plan, is the correct key for the whole managed chain.
      user: MANAGED_CREATOR_WHERE,
    },
    orderBy: { scheduledAt: "asc" },
    take: MAX_ROWS,
    select: {
      id: true,
      description: true,
      scheduledAt: true,
      createdAt: true,
      vaSentToBrandAt: true,
      vaDecidedAt: true,
      premiumRail: true,
      // MANAGED_FULFILMENT_SELECT feeds the entitlement half of the gate below;
      // id + name feed the card.
      user: { select: { id: true, name: true, ...MANAGED_FULFILMENT_SELECT } },
      campaign: {
        select: {
          id: true,
          name: true,
          brandContactNote: true,
          // brandId + brand.orgType feed isBrandSponsoredCampaign so the card
          // knows whether to render the brand affordances.
          brandId: true,
          brand: { select: { name: true, orgType: true } },
        },
      },
      video: { select: { id: true, filename: true, storagePath: true } },
      targets: {
        select: {
          connectedAccount: { select: { platform: true, username: true } },
        },
      },
    },
  });

  // ENTITLEMENT HALF OF THE GATE. The `where` above narrows by ROSTER only —
  // `effectivePlan` is not expressible as a Prisma filter (it UPGRADES a FREE
  // row with a live trial to MAX, so a `plan: { in: [...] }` prefilter would
  // drop entitled creators, and re-encoding the lapse rule in SQL would be a
  // second implementation of it). So the roster query stays the cheap relational
  // EXISTS it always was, and the decision is made here, once, by the shared
  // predicate. A creator whose plan lapsed drops OUT of every VA's queue while
  // their VaAssignment row stays intact.
  const entitled = rows.filter((post) => isVaManagedFulfilmentActive(post.user));

  // Resolve signed preview URLs in parallel; a missing object yields a null url
  // rather than failing the whole list (matches GET /api/brand/approval).
  return Promise.all(
    entitled.map(async (post): Promise<VaApprovalQueueRow> => {
      let videoUrl: string | null = null;
      if (post.video?.storagePath) {
        try {
          videoUrl = await createSignedDownloadUrl(
            post.video.storagePath,
            PREVIEW_TTL_SECONDS,
          );
        } catch {
          videoUrl = null;
        }
      }
      return {
        id: post.id,
        caption: post.description,
        scheduledAt: post.scheduledAt.toISOString(),
        createdAt: post.createdAt.toISOString(),
        vaSentToBrandAt: post.vaSentToBrandAt
          ? post.vaSentToBrandAt.toISOString()
          : null,
        vaDecidedAt: post.vaDecidedAt ? post.vaDecidedAt.toISOString() : null,
        student: { id: post.user.id, name: post.user.name },
        isBrandSponsored: isBrandSponsoredCampaign(post.campaign),
        premiumRail: post.premiumRail,
        campaign: post.campaign
          ? {
              id: post.campaign.id,
              name: post.campaign.name,
              brandName: post.campaign.brand?.name ?? null,
              brandContactNote: post.campaign.brandContactNote,
            }
          : null,
        video: post.video
          ? { id: post.video.id, filename: post.video.filename, videoUrl }
          : null,
        platforms: dedupePlatforms(post.targets),
      };
    }),
  );
}
