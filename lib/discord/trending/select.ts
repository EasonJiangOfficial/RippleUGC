/**
 * lib/discord/trending/select.ts — the per-drop selection query (U4 of
 * tmp/PLAN-discord-trending-drops.md, §6.1).
 *
 * ═══ WHY THIS READS getTrendingFeed(), NOT TrendVideo ALONE ════════════════
 * `getTrendingFeed()` (lib/inspiration/trending-feed.ts) is a scored UNION of
 * `TrendVideo` and popular-creator `PublicCreatorVideo` rows — a `TrendVideo`
 * table query alone is a DIFFERENT, narrower thing, and the plan calls out
 * that an earlier draft of this design used exactly that mistake and was
 * unbuildable as a result (the union is the whole point of the feed). It
 * already applies `thumbnailDeadAt: null`, the popular-creator gate, and
 * `diversifyByCreator` — none of that is reimplemented here.
 *
 * ═══ THE PURE CORE / DB-GLUE SPLIT (mirrors deliver.ts) ════════════════════
 * `selectTrendingDropCandidates` takes its data sources as an injected
 * `SelectionDeps` bag, so every selection RULE (media-key exclusion,
 * delivered exclusion, readiness ordering, maxPerDrop, the probe bound) is
 * unit-testable with zero database, zero mocking of Prisma internals.
 * `selectTrendingDropCandidatesForConfig` is the thin production wrapper
 * that wires the real `getTrendingFeed`, a real `discordTrendDelivery`
 * lookup, and the real `findCachedTranscript`.
 */
import { prisma } from "@/lib/prisma";
import { getTrendingFeed, type TrendingFeedItem } from "@/lib/inspiration/trending-feed";
import { mediaKeyFromUrl } from "@/lib/inspiration/media-key";
import { findCachedTranscript } from "@/lib/inspiration/transcript-lookup";
import type { ClaimInput } from "./deliver";

/**
 * ponytail: `getTrendingFeed` hard-caps `limit` at 60 and diversifies BEFORE
 * slicing (lib/inspiration/trending-feed.ts:161), so a config that has
 * already consumed all 60 currently-ranked items gets an empty drop until
 * new videos enter the recency window. Upgrade path if it bites: raise the
 * config's `recencyDays`, or lift the feed's own cap — do NOT add a second
 * scorer here (plan §6.1's known-ceiling note).
 */
export const SELECTION_FEED_LIMIT = 60;

export interface SelectionConfigInput {
  readonly id: string;
  readonly recencyDays: number;
  readonly maxPerDrop: number;
}

/** `ClaimInput`'s `sourceType` union — `TrendingFeedItem.source` uses the
 *  shorter "PUBLIC_CREATOR" spelling (it's a UI-facing label), so this maps
 *  it onto the schema/claim spelling once, here, rather than at every call
 *  site that eventually calls `claimTrendDelivery`. */
function toClaimSourceType(source: TrendingFeedItem["source"]): ClaimInput["sourceType"] {
  return source === "TREND_VIDEO" ? "TREND_VIDEO" : "PUBLIC_CREATOR_VIDEO";
}

export interface SelectionCandidate {
  readonly item: TrendingFeedItem;
  /** `mediaKeyFromUrl(item.postUrl).key` — the idempotency key (plan §3). */
  readonly mediaIdentity: string;
  /** Pre-shaped for `claimTrendDelivery` (deliver.ts) — everything a caller
   *  needs to claim this candidate except `feedConfigId` and `trigger`,
   *  which only the caller (the sweep / `/trending`) knows. */
  readonly sourceType: ClaimInput["sourceType"];
  readonly sourceId: string;
  readonly postUrl: string;
}

/** The three data sources this query needs, injected so the selection RULES
 *  are testable without a database (mirrors deliver.ts's `TrendDeliveryDb`
 *  pattern of a minimal injectable surface). */
export interface SelectionDeps {
  readonly getTrendingFeed: (opts: {
    recencyDays?: number;
    limit?: number;
  }) => Promise<TrendingFeedItem[]>;
  /** The delivery ledger's "already handled" filter (plan §6.1) — given a
   *  feedConfigId and a candidate set of media identities, returns the
   *  subset already present in `DiscordTrendDelivery` for that config. */
  readonly findDeliveredMediaIdentities: (
    feedConfigId: string,
    mediaIdentities: string[],
  ) => Promise<Set<string>>;
  readonly findCachedTranscript: (postUrl: string) => Promise<unknown | null>;
}

/**
 * Select up to `config.maxPerDrop` candidates for one feed config (plan
 * §6.1). Order of operations:
 *
 *   1. Fetch the real union feed, ranked (`getTrendingFeed`).
 *   2. Key every item with `mediaKeyFromUrl` — a `null` key EXCLUDES the
 *      item outright (plan §3: posting what can't be deduped guarantees a
 *      repeat; a miss just costs one skipped video).
 *   3. Exclude anything already in this config's delivery ledger — the
 *      ONLY "already handled" filter (no `lastPostedAt` cursor, so an item
 *      that didn't make today's cut is still eligible tomorrow).
 *   4. Probe transcript readiness for at most `maxPerDrop * 3` of the
 *      remaining candidates (bounded — this cannot become an unbounded
 *      number of cache lookups regardless of feed size), preserving each
 *      group's original rank order; ready items sort first.
 *   5. Slice to `maxPerDrop`.
 *
 * `getTrendingFeed` already applies `thumbnailDeadAt: null` and the
 * popular-creator gate — neither is re-checked here.
 */
export async function selectTrendingDropCandidates(
  config: SelectionConfigInput,
  deps: SelectionDeps,
): Promise<SelectionCandidate[]> {
  const items = await deps.getTrendingFeed({
    recencyDays: config.recencyDays,
    limit: SELECTION_FEED_LIMIT,
  });

  const keyed = items
    .map((item) => ({ item, key: mediaKeyFromUrl(item.postUrl)?.key ?? null }))
    .filter((c): c is { item: TrendingFeedItem; key: string } => c.key !== null);

  if (keyed.length === 0) return [];

  const delivered = await deps.findDeliveredMediaIdentities(
    config.id,
    keyed.map((c) => c.key),
  );

  const fresh = keyed.filter((c) => !delivered.has(c.key)); // rank order preserved

  const probeBound = Math.max(config.maxPerDrop, 0) * 3;
  const probe = fresh.slice(0, probeBound);

  const ready: typeof probe = [];
  const notReady: typeof probe = [];
  for (const candidate of probe) {
    const transcript = await deps.findCachedTranscript(candidate.item.postUrl);
    (transcript ? ready : notReady).push(candidate);
  }

  return [...ready, ...notReady].slice(0, config.maxPerDrop).map((c) => ({
    item: c.item,
    mediaIdentity: c.key,
    sourceType: toClaimSourceType(c.item.source),
    sourceId: c.item.id,
    postUrl: c.item.postUrl,
  }));
}

/** Production `findDeliveredMediaIdentities` — a single `IN`-scoped lookup
 *  against the delivery ledger (U1's `@@index([status, nextAttemptAt])`
 *  doesn't cover this, but `@@unique([feedConfigId, mediaIdentity])` does —
 *  same index, `feedConfigId` prefix). */
async function findDeliveredMediaIdentitiesReal(
  feedConfigId: string,
  mediaIdentities: string[],
): Promise<Set<string>> {
  if (mediaIdentities.length === 0) return new Set();
  const rows = await prisma.discordTrendDelivery.findMany({
    where: { feedConfigId, mediaIdentity: { in: mediaIdentities } },
    select: { mediaIdentity: true },
  });
  return new Set(rows.map((r) => r.mediaIdentity));
}

/**
 * Production wrapper — wires the REAL `getTrendingFeed()` union, the real
 * delivery-ledger lookup, and the real `findCachedTranscript`. This is the
 * function a future worker unit (U7) calls; nothing else in this module
 * touches Prisma.
 */
export async function selectTrendingDropCandidatesForConfig(
  config: SelectionConfigInput,
): Promise<SelectionCandidate[]> {
  return selectTrendingDropCandidates(config, {
    getTrendingFeed,
    findDeliveredMediaIdentities: findDeliveredMediaIdentitiesReal,
    findCachedTranscript,
  });
}
