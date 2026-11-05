/**
 * ONE answer to "are these two `PlatformPost` rows the same real-world post?".
 *
 * WHY THIS EXISTS (2026-08-24, production)
 * ────────────────────────────────────────
 * The same social account can be connected through TWO providers. Post for Me
 * and Outstand hand back DIFFERENT `platformUserId` values for one account
 * (Instagram: `17841…` IGSIDs vs `2823…`), so the
 * `@@unique([userId, platform, platformUserId])` key never matches across
 * providers and each provider syncs its OWN full set of `PlatformPost` rows
 * for the SAME media. Production carries 247 such Instagram pairs.
 *
 * NO read path anywhere filters aggregation on `ConnectedAccount.provider`,
 * and `lib/video-identity.ts` unions posts only on a shared `unifiedVideoId`
 * or `scheduledPostId` — never on the platform's post id — so a duplicate is
 * always its own component. What kept most surfaces honest was luck
 * (`disconnectedAt`, `campaign.brandId` pinning), not design; a LIVE,
 * campaignless duplicate account escaped both and every unscoped counter
 * counted its posts twice.
 *
 * WHY THE PLATFORM POST ID IS THE IDENTITY
 * ────────────────────────────────────────
 * It is the only identifier the two providers SHARE. `platformUserId` and
 * `providerAccountId` are provider-namespaced, and an @handle is renameable
 * and recyclable — neither is proof of identity across providers. The
 * platform's own media id is issued by the platform itself and is the same
 * string whoever fetched it.
 *
 * It is also the answer the rest of the repo already gives to this question,
 * which is the point — a value that answers one question two different ways is
 * how this codebase has shipped repeat defects:
 *   - `PlatformPost @@unique([connectedAccountId, platformPostId])`;
 *   - `lib/connected-account/dedupe.ts` collides on exactly that key;
 *   - `rankDedupedVideos` in `lib/community/dashboard/content.ts` already keys
 *     an un-unified video on `post::<platformPostId>`.
 *
 * `platform` is folded into the key because a media id is only guaranteed
 * unique WITHIN a platform.
 *
 * WHAT THIS IS NOT: it is not a replacement for `UnifiedVideo` grouping. That
 * answers "the same video CROSS-POSTED to several platforms"; this answers
 * "the same single post, fetched twice". Use this for per-post sums. Same-video
 * grouping must retain all rows until their identity edges have been joined;
 * choosing a survivor first can discard a twin's UnifiedVideo or schedule link.
 *
 * PURE — no Prisma, no I/O, no mutation of inputs.
 */

/** The minimum a row needs to be identified. */
export interface IdentifiablePlatformPost {
  platform: string;
  /**
   * NOT NULL in the schema, but typed loosely here because a caller can
   * project a row without it. A row that carries no id is a known unknown, not
   * an identity — {@link dedupePlatformPosts} passes it through untouched
   * rather than collapsing every such row onto one key.
   */
  platformPostId?: string | null;
  viewCount?: number | null;
}

/** Identity key of one platform post. `PlatformPost.platformPostId` is NOT NULL. */
export function platformPostKey(row: {
  platform: string;
  platformPostId: string;
}): string {
  return `${row.platform}::${row.platformPostId}`;
}

/**
 * Collapse rows that are the same real-world post.
 *
 * The survivor is the copy with the HIGHEST `viewCount`, never the sum: a
 * duplicate can carry views on BOTH copies (1,110 of 1,160 live duplicate
 * pairs measured 2026-11-05). Summing would double-count the same post; `max`
 * keeps its best reading. This survivor does not preserve every copy's
 * grouping edges: video grouping must see all rows before choosing a copy.
 *
 * ORDER-STABLE: the survivor keeps the position of the FIRST row seen for its
 * key, so a caller whose downstream pick or paging is order-sensitive (the
 * Top-Videos grid pins a deterministic `orderBy` for exactly that reason) sees
 * the same sequence it did before.
 */
export function dedupePlatformPosts<T extends IdentifiablePlatformPost>(
  rows: readonly T[],
): T[] {
  const slotByKey = new Map<string, number>();
  const out: T[] = [];
  for (const row of rows) {
    if (!row.platformPostId) {
      // No id, no claim of identity. Never merge on absence.
      out.push(row);
      continue;
    }
    const key = platformPostKey({
      platform: row.platform,
      platformPostId: row.platformPostId,
    });
    const slot = slotByKey.get(key);
    if (slot === undefined) {
      slotByKey.set(key, out.length);
      out.push(row);
      continue;
    }
    if ((row.viewCount ?? 0) > (out[slot].viewCount ?? 0)) out[slot] = row;
  }
  return out;
}

/**
 * True when `platformPostId` is a PROVIDER PUBLISH HANDLE rather than a
 * platform-issued media id.
 *
 * Post for Me's publish confirmation (`platform_data.id`) does not always
 * hand back the native id. For some upload routes it returns its OWN publish
 * ref — `v_pub_url~v2-1.765…` for a url-sourced upload and
 * `v_pub_file~v2-1.767…` for a file-sourced one. Both get stored verbatim by
 * {@link trackPublishedPost}, and neither will ever appear in the account
 * feed, so a row holding one can never be joined to its metrics.
 *
 * The codebase only ever knew the `v_pub_url` half. Production on 2026-08-24
 * carried 315 TikTok rows holding a handle — 211 `v_pub_file`, 104
 * `v_pub_url` — and every single one was stuck at 0 views with a null
 * `viewsSyncedAt`, against 7,897 healthy numeric-id rows. Match the FAMILY,
 * not one member of it, so a third route PFM adds tomorrow is covered.
 */
export function isProviderPublishHandle(
  platformPostId: string | null | undefined,
): boolean {
  return /^v_pub_[a-z]+~/.test(platformPostId ?? "");
}
