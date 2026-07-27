/**
 * Refresh system — target + campaign link helpers (#177).
 *
 * CampaignRefreshLink + RefreshTarget are the authoritative inspiration
 * membership model (Phase 5). Legacy InspirationSource is removed.
 */
import { prisma } from "@/lib/prisma";
import type {
  InspirationOrigin,
  Platform,
  Prisma,
  PublicCreator,
} from "@prisma/client";
import { canonicalCreatorUsername } from "@/lib/inspiration/creator-identity";

/**
 * Canonicalize identically to `PublicCreator.username`'s own canonical form
 * (`lower(btrim(strip-leading-@(raw)))` — see creator-identity.ts) rather
 * than a bare `.toLowerCase()`. The two MUST share one implementation: a
 * key that only lowercases (not trims) drifts from a canonicalized username
 * the instant either side rewrites a trailing-space handle, and
 * `ensurePublicCreatorTarget` then mints a SECOND `RefreshTarget` for a
 * creator that already has one — splitting its `CampaignRefreshLink` rows
 * across two targets. Four production rows carried the pre-fix drifted key
 * on 2026-07-26 (see scripts/repair-refresh-target-dedupkey-drift.ts).
 */
export function publicCreatorDedupKey(
  platform: Platform,
  username: string,
): string {
  return `pc:${platform}:${canonicalCreatorUsername(username)}`;
}

/** Prisma unique-constraint violation (P2002) — structural, no runtime import. */
function isUniqueConstraintViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "P2002"
  );
}

export async function ensurePublicCreatorTarget(
  publicCreatorId: string,
  platform: Platform,
  username: string,
): Promise<string> {
  const dedupKey = publicCreatorDedupKey(platform, username);
  const row = await prisma.refreshTarget.upsert({
    where: { dedupKey },
    create: {
      kind: "PUBLIC_CREATOR",
      dedupKey,
      publicCreatorId,
    },
    // NON-REPOINTING: the lowercased dedupKey is shared by every casing of a
    // handle, and every campaign's links for that handle render through this
    // ONE target. Writing publicCreatorId on the conflict arm would silently
    // move ALL of those links (manual ones included) onto the caller's row
    // and detach the current row's scrape history. An existing target keeps
    // its row — callers ADOPT it as the handle's identity (the sync resolves
    // identities through the target first; see lib/brand-inspiration.ts).
    update: {},
    select: { id: true, publicCreatorId: true },
  });
  // Repair-only write: a PUBLIC_CREATOR target without a row (anomalous —
  // the relation cascades on delete) may adopt the caller's row. This never
  // moves a LIVE pointer, so it cannot repoint existing links' identity.
  //
  // GUARDED compare-and-set (fixes the check-then-update race): two writers
  // can both read a null pointer before either writes and both fire the repair.
  // Benign today (they write the same publicCreatorId), but the plain `update`
  // is a lost-update-shaped write. The `updateMany` with `publicCreatorId:
  // null` in the predicate makes it a true CAS — only the writer that still
  // sees a null pointer repairs it; a racing writer that already set the row
  // matches 0 rows and no-ops, so it can NEVER overwrite a now-live pointer.
  // Preserves the non-repointing invariant even under concurrency.
  if (row.publicCreatorId === null) {
    await prisma.refreshTarget.updateMany({
      where: { dedupKey, publicCreatorId: null },
      data: { publicCreatorId },
    });
  }
  return row.id;
}

/**
 * Resolve the shared PublicCreator IDENTITY for a handle — the row every
 * existing link for the handle already renders through — so callers scrape and
 * link that row instead of forking a parallel lowercase row that a legacy
 * mixed-case row would shadow. Resolution happens BEFORE any scrape.
 *
 *   1. If a RefreshTarget already exists for the (lowercased) dedupKey, ADOPT
 *      its current PublicCreator row (legacy mixed-case rows included). That is
 *      the identity all of the handle's links render through — the same
 *      non-repointing adoption ensurePublicCreatorTarget performs.
 *   2. Else adopt an existing PublicCreator for the handle CASE-INSENSITIVELY
 *      (backed by the lower(username) index) rather than forking a parallel
 *      lowercase row next to a legacy mixed-case one.
 *   3. Else create the exact-lowercase row (input is expected pre-normalized).
 *
 * `created` is true only when step 3 minted a brand-new row — callers use it to
 * decide whether to clear a prior scrapeError before re-scraping.
 */
export async function resolvePublicCreatorIdentity(
  platform: Platform,
  username: string,
): Promise<{ creator: PublicCreator; created: boolean }> {
  const dedupKey = publicCreatorDedupKey(platform, username);

  // (1) Target-first: adopt whatever row the handle's links already resolve to.
  const target = await prisma.refreshTarget.findUnique({
    where: { dedupKey },
    select: { publicCreatorId: true },
  });
  if (target?.publicCreatorId) {
    const creator = await prisma.publicCreator.findUnique({
      where: { id: target.publicCreatorId },
    });
    if (creator) return { creator, created: false };
  }

  // (2) No live target row → adopt an existing row for the handle
  //     case-insensitively (a legacy mixed-case row shares this handle's
  //     lower(username) identity) instead of forking a lowercase parallel.
  //     #SEC-7: order deterministically. Without orderBy, pre-existing
  //     case-duplicate legacy rows would let findFirst adopt an ARBITRARY row's
  //     scrape history — a different one per call. Always adopt the OLDEST.
  const existing = await prisma.publicCreator.findFirst({
    where: { platform, username: { equals: username, mode: "insensitive" } },
    orderBy: { createdAt: "asc" },
  });
  if (existing) return { creator: existing, created: false };

  // (3) Brand-new handle → create the exact-lowercase row. #SEC-6: two
  //     concurrent first-time adds of the same handle race on the
  //     @@unique([platform, username]) index — the loser's create throws P2002.
  //     Instead of 500ing, adopt the winner via the same case-insensitive
  //     lookup (steps 1/2 semantics), so the race resolves to the one shared row.
  try {
    const creator = await prisma.publicCreator.create({
      data: { platform, username },
    });
    return { creator, created: true };
  } catch (err) {
    if (isUniqueConstraintViolation(err)) {
      const winner = await prisma.publicCreator.findFirst({
        where: { platform, username: { equals: username, mode: "insensitive" } },
        orderBy: { createdAt: "asc" },
      });
      if (winner) return { creator: winner, created: false };
    }
    throw err;
  }
}

export async function linkTargetToCampaign(
  campaignId: string,
  targetId: string,
  origin: InspirationOrigin,
): Promise<string> {
  const link = await prisma.campaignRefreshLink.upsert({
    where: { campaignId_targetId: { campaignId, targetId } },
    create: { campaignId, targetId, origin },
    // Origin is CREATE-ONLY for the sync path. A CAMPAIGN (sync-managed) link
    // must NEVER flip an existing row's origin: a manually-added (MANUAL) row
    // that races the sync would otherwise become sync-managed and deletable by
    // a later reconcile. A MANUAL (manual-add) link still writes origin on
    // conflict — upgrading an existing CAMPAIGN row to MANUAL is protective
    // (the user explicitly chose to track that account, so reconcile must
    // leave it alone). `origin` is the only mutable field on the row, so the
    // CAMPAIGN branch's empty update preserves every other field.
    update: origin === "CAMPAIGN" ? {} : { origin },
    select: { id: true },
  });
  return link.id;
}

/** Link a public creator to a campaign via RefreshTarget tables. */
export async function linkPublicCreatorToCampaign(input: {
  campaignId: string;
  publicCreatorId: string;
  platform: Platform;
  username: string;
  origin: InspirationOrigin;
}): Promise<string> {
  const targetId = await ensurePublicCreatorTarget(
    input.publicCreatorId,
    input.platform,
    input.username,
  );
  return linkTargetToCampaign(input.campaignId, targetId, input.origin);
}

/** @deprecated Use linkPublicCreatorToCampaign — kept for test imports during transition. */
export const dualWriteInspirationSourceLink = linkPublicCreatorToCampaign;

export async function findCampaignLinkByPublicCreator(
  campaignId: string,
  publicCreatorId: string,
): Promise<{ id: string } | null> {
  return prisma.campaignRefreshLink.findFirst({
    where: {
      campaignId,
      target: { publicCreatorId },
    },
    select: { id: true },
  });
}

/** Remove the campaign link for a public creator (target row retained). */
export async function unlinkPublicCreatorFromCampaign(
  campaignId: string,
  publicCreatorId: string,
): Promise<void> {
  try {
    const target = await prisma.refreshTarget.findFirst({
      where: { publicCreatorId },
      select: { id: true },
    });
    if (!target) return;
    await prisma.campaignRefreshLink.deleteMany({
      where: { campaignId, targetId: target.id },
    });
  } catch (err) {
    console.error("[refresh/targets] unlinkPublicCreatorFromCampaign failed:", err);
  }
}

export async function deleteCampaignRefreshLinks(
  where: Prisma.CampaignRefreshLinkWhereInput,
  tx?: Prisma.TransactionClient,
): Promise<number> {
  const client = tx ?? prisma;
  const res = await client.campaignRefreshLink.deleteMany({ where });
  return res.count;
}

export function connectedAccountDedupKey(connectedAccountId: string): string {
  return `ca:${connectedAccountId}`;
}

export async function ensureConnectedAccountTarget(
  connectedAccountId: string,
): Promise<string> {
  const dedupKey = connectedAccountDedupKey(connectedAccountId);
  const row = await prisma.refreshTarget.upsert({
    where: { dedupKey },
    create: {
      kind: "CONNECTED_ACCOUNT",
      dedupKey,
      connectedAccountId,
    },
    update: { connectedAccountId },
    select: { id: true },
  });
  return row.id;
}

export const DEFAULT_REFRESH_TAG_NAMES = {
  COMPETITORS: "Competitors",
  BRAND_CREATORS: "Brand creators",
  MY_ACCOUNTS: "My accounts",
} as const;

export async function ensureRefreshTag(
  userId: string,
  name: string,
): Promise<string> {
  const row = await prisma.refreshTag.upsert({
    where: { userId_name: { userId, name } },
    create: { userId, name },
    update: {},
    select: { id: true },
  });
  return row.id;
}

export async function assignTagToTarget(
  tagId: string,
  targetId: string,
): Promise<void> {
  await prisma.refreshTagOnTarget.upsert({
    where: { tagId_targetId: { tagId, targetId } },
    create: { tagId, targetId },
    update: {},
  });
}

export function tagNameForOrigin(origin: InspirationOrigin): string {
  return origin === "MANUAL"
    ? DEFAULT_REFRESH_TAG_NAMES.COMPETITORS
    : DEFAULT_REFRESH_TAG_NAMES.BRAND_CREATORS;
}
