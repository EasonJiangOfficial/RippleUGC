ingerprint.test.ts:127:    const res = await recordFingerprintAndEnforce(args);
lib/connected-account/__tests__/trial-fingerprint.test.ts:148:    const res = await recordFingerprintAndEnforce(args);
lib/connected-account/__tests__/trial-fingerprint.test.ts:162:    const res = await recordFingerprintAndEnforce(args);
lib/connected-account/__tests__/trial-fingerprint.test.ts:170:    const res = await recordFingerprintAndEnforce(args);
lib/connected-account/__tests__/trial-fingerprint.test.ts:176:    const res = await recordFingerprintAndEnforce({ ...args, platformUserId: "" });
lib/connected-account/__tests__/trial-fingerprint.test.ts:205:    const res = await recordFingerprintAndEnforce(args);
lib/connected-account/__tests__/trial-fingerprint.test.ts:238:    const res = await recordFingerprintAndEnforce(args);
lib/connected-account/__tests__/trial-fingerprint.test.ts:260:    await recordFingerprintAndEnforce(args);
lib/connected-account/__tests__/trial-fingerprint.test.ts:277:    const res = await recordFingerprintAndEnforce(args);
lib/connected-account/__tests__/trial-fingerprint.test.ts:299:      const res = await recordFingerprintAndEnforce(args);
lib/connected-account/__tests__/recycle-taint.test.ts:15: *   - Soft-disconnected accounts are INCLUDED (disconnecting the recycled
lib/connected-account/__tests__/recycle-taint.test.ts:46:  it("no connected accounts → false, fingerprints never queried", async () => {
lib/refresh/__tests__/backfill.test.ts:38:  it("dry-run counts connected accounts without writing", async () => {
lib/help/system-prompt.ts:21:**Auto Poster** (/posts/create) — Two tabs: **New video**, which walks you step by step through either "Post" (you already have the video) or "Plan" (you need to plan it, optionally starting from a reference video), and **Planner**, the list of everything upcoming with a List/Calendar toggle. Plan, upload, and schedule posts. Videos move through creative phases — Not Started → Filming → Editing → Posted — and you can drag a video between phases as you work. Planner rows show your real videos and drafts for the day (it no longer shows template/placeholder rows once you have real work). Pick connected accounts, set date/time, write captions, add hashtags, attach a reference video, and batch-import from Google Drive.
lib/help/system-prompt.ts:41:**Scheduling** — Pick a video, select accounts, choose date/time, write caption + hashtags. One scheduled post can cross-post to Instagram, TikTok, and YouTube at once and still counts as a single post toward your daily limit. Posts are published automatically at their scheduled time.
lib/refresh/__tests__/targets.test.ts:456:  it("prefixes connected account id", () => {
lib/brand/overview.ts:166: * Sum CURRENT follower counts across the org's live connected accounts —
lib/brand/monthly-paid.ts:28: * Current-campaign pay config for one connected account (plain numbers).
lib/token-refresh.ts:401:      disconnectedAt: null, // skip disconnected accounts
lib/oauth-pfm-pending-attach.ts:7: * campaignId). Binding the freshly-connected account to the campaign the user
lib/editor/planner.ts:23: * PostTarget / connected account, and no pay/earnings column.
lib/brand-inspiration.ts:20: * OTHER brands' campaigns) is excluded, as are disconnected accounts,
lib/brand-inspiration.ts:158: * Pure combiner for both legs. Disconnected accounts are already filtered by
lib/va/schedule/types.ts:47:  /** Stable key for the connected account (same-account-gap enforcement). */
lib/__tests__/brand-view-stats.test.ts:68:  it("scopes the query to members' active connected accounts (no campaign filter)", async () => {
lib/publish-guard.ts:7: * still holds an in-memory snapshot of the post + connected account with valid
lib/publish-guard.ts:18: *     target's connected account must still be attached to that same campaign.
lib/publish-guard.ts:48: * @param connectedAccountId - the target's connected account.
lib/publish-guard.ts:84:  // The connected account itself was removed.
lib/publish-guard.ts:88:      reason: `connected account ${connectedAccountId} no longer exists`,
lib/publish-guard.ts:97:      reason: `connected account ${connectedAccountId} is no longer attached to campaign ${originalCampaignId} (campaign deleted or account reassigned mid-flight)`,
lib/__tests__/brand-inspiration-scope.test.ts:282:  it("never syncs placeholder usernames, disconnected accounts, display-name junk, or unscrapeable platforms", async () => {
lib/__tests__/brand-inspiration-scope.test.ts:297:    // Disconnected account still attached to the campaign row.
lib/__tests__/retainer-earnings-estimate.test.ts:29: *      has no connected account even though the engine still owes it.
lib/__tests__/retainer-earnings-estimate.test.ts:182:  it("counts a retainer campaign with NO connected accounts", () => {
lib/__tests__/publish-guard.test.ts:6: * in-memory snapshot of the connected account (with valid tokens). Without this
lib/__tests__/publish-guard.test.ts:16: *   - the connected account row is gone, or
lib/__tests__/publish-guard.test.ts:75:  it("is NOT intact when the connected account no longer exists", async () => {
lib/view-freeze.ts:5: * campaign's connected accounts: a post older than the resolved window stops
lib/view-freeze.ts:59: * Resolve the effective counting window for one connected account: its
lib/__tests__/brand-inspiration-lifecycle.test.ts:103:  it("skips disconnected accounts", async () => {
lib/creator/__tests__/onboarding-roadmap-shared.test.ts:553:    // with zero connected accounts and no linked Drive can still satisfy it
lib/__tests__/remove-creator.test.ts:160:    // Scoped: only the creator's still-connected accounts whose campaign
lib/__tests__/remove-creator.test.ts:241:    // scoped to THIS org's connected accounts (resolved before the detach).
lib/portfolio/live-examples-db.ts:12: * therefore never pull another creator's videos, and a disconnected account
lib/portfolio/live-examples-db.ts:48: * Instagram/TikTok only, owner-scoped, excludes disconnected accounts,
lib/portfolio/detected-brands.ts:5: *   1. brand-sponsored campaigns the creator's connected accounts belong to
lib/inspiration/connected-account-popular-sync.ts:169: * fall back to the same creator's OTHER active connected accounts, oldest-
lib/community/impersonation-route-classes.ts:49:  "app/api/accounts/[id]/cookies/route.ts": "exempt: session-user's OWN connected accounts (requireSession self-scope; not resolveActingUserId)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
lib/community/impersonation-route-classes.ts:52:  "app/api/accounts/[id]/tiktok-creator-info/route.ts": "exempt: session-user's OWN connected accounts (requireSession self-scope; not resolveActingUserId)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
lib/community/impersonation-route-classes.ts:53:  "app/api/accounts/route.ts": "exempt: session-user's OWN connected accounts (requireSession self-scope; not resolveActingUserId)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
lib/community/impersonation-route-classes.ts:274:  "app/api/campaigns/[id]/refresh-views/route.ts": "scoped-by-relation", // single-campaign guard (sessionControlsCampaign) before syncing the campaign's connected accounts
lib/plan.ts:575:      // Downgrade to FREE disables auto-warmup on every connected account
lib/creator/api-prefixes.ts:134:  // ── /api/accounts — the creator's connected accounts; `where: { id, userId }` ─
lib/campaign/attach-wizard-accounts.ts:159:    // just-connected account is a RECONNECT: an upsert keeps the row's original
lib/campaign/attach-wizard-accounts.ts:168:    // deliberately does NOT filter campaignId: if the just-connected account is
lib/campaign/attach-wizard-accounts.ts:207:          // ACTUAL just-connected account sits fresh and orphaned. Distinguish:
lib/campaign/attach-wizard-accounts.ts:246:    // can still bind the WRONG account when the just-connected account is a
lib/campaign/__tests__/attach-wizard-accounts.test.ts:230:  it("attaches BOTH connected accounts to the replica (master never mutated)", async () => {
lib/campaign/__tests__/attach-wizard-accounts.test.ts:508:      async () => "pfm-OLD", // webhook marker → the just-reconnected account
lib/campaign/__tests__/attach-wizard-accounts.test.ts:575:          // The ACTUAL just-connected account — fresh + orphaned.
lib/instagram/profile.ts:124: * Fetch and persist profile for a connected account.
lib/editor/__tests__/planner.test.ts:102:  it("never selects hashtags / targets / connected accounts", async () => {
lib/inspiration/placeholder-handle.ts:34: * real scraped/connected account handle.
lib/campaign/__tests__/required-platforms.test.ts:95:  it("returns the required platforms with no connected account, canonical order", () => {
lib/campaign/__tests__/required-platforms.test.ts:108:  it("treats no connected accounts as every required platform missing", () => {
lib/campaign/niche-stamp.ts:72: * Stamp the campaign's niche onto the creator's connected accounts'
lib/campaign/niche-stamp.ts:74: * the creator has no connected accounts. Never throws.
lib/inspiration/__tests__/creator-dedupe-plan.test.ts:78:  it("an IG/TikTok handle IS the identity, even with several connected accounts", () => {
lib/inspiration/__tests__/creator-dedupe-plan.test.ts:172:    // family is also independently confirmed as SEPARATE connected accounts
lib/inspiration/__tests__/popular-review-queue.test.ts:14: *   dead      -> a PLATFORM row whose connected account is gone
lib/payout/wise-payouts.ts:1031: * Business profile instead of a brand's connected account. `credentials`
lib/community/session-scope.ts:141: * target, connected account) is admissible iff its CAMPAIGN passes the canonical
lib/inspiration/__tests__/creator-hub.test.ts:304:    // rows, so most connected accounts were simply unreachable. Group is not
lib/inspiration/__tests__/creator-hub.test.ts:364:    // PLATFORM row whose connected account went away: promotedByAdmin holds,
lib/inspiration/__tests__/connected-account-popular-sync.test.ts:245:  it("creates a PLATFORM row for a brand-new connected account", async () => {
lib/inspiration/__tests__/connected-account-popular-sync.test.ts:391:  it("a disconnected account (disconnectedAt set) is excluded from the active set and its row churns", async () => {
lib/inspiration/__tests__/connected-account-popular-sync.test.ts:412:    // Disconnected accounts are filtered out of findMany's active set (the
lib/inspiration/__tests__/connected-account-popular-sync.test.ts:430:    // ConnectedAccount.username, and a connected account whose username
lib/community/dashboard-types.ts:21: *    member's connected accounts), NOT ScheduledPost — see lib/brand-view-stats.
lib/community/dashboard-types.ts:476:  /** The creator's connected accounts on THIS brand's campaigns (deduped per
lib/community/dashboard-types.ts:566:  /** Handle of the connected account the post went out on (no "@"). Null for
lib/community/dashboard/__tests__/top-creators.test.ts:317:    // excludes disconnected accounts.
lib/sync/follower-sync.ts:246: * Refresh `followersCount` for one connected account. Routes by platform
lib/dashboard-earnings.ts:249:/** Campaign identity + current-rate fallback for one connected account. */
lib/dashboard-earnings.ts:272: * with zero connected accounts must still count. A scope-keyed derivation only
lib/sync/campaign-pay-snapshot.ts:84: * Look up the campaign pay rate for a connected account at sync time.
lib/campaigns/creator-leaderboard/aggregate.ts:16: *    scan over the campaign's connected accounts (`disconnectedAt: null`,
lib/campaigns/creator-leaderboard/aggregate.ts:36: * the connected accounts CURRENTLY attached to it (`disconnectedAt: null`). A
lib/community/dashboard/__tests__/creators-health.test.ts:177:    // Scans PlatformPost via connected accounts only, never a campaignId.
lib/community/dashboard/__tests__/content.test.ts:169:    // Query scoped to connected accounts only, never a campaignId.
lib/community/dashboard/creators-health.ts:5: * `userId` across ALL their connected accounts (i.e. ALL their synced content),
lib/community/dashboard/creators-health.ts:84: * One `platformPost.findMany` over the members' connected accounts powers
lib/sync/__tests__/follower-sync.test.ts:7: * profile sync). PFM-connected accounts — the standard path — never got a
lib/community/dashboard/content.ts:94:  /** Handle of the connected account the post went out on (no "@"). */
lib/community/dashboard/content.ts:172: * - topVideos: PlatformPost across members' connected accounts ordered by
lib/community/dashboard/leaderboard-accounts.ts:14: * pattern exactly (#244): handles come ONLY from currently-connected accounts
lib/community/dashboard/leaderboard-accounts.ts:47:   * lens (all the member's connected accounts).
lib/sync/instagram-sync.ts:2: * Sync all Instagram posts for a connected account.
lib/campaigns/creator-leaderboard/types.ts:15: * PlatformPosts whose connected account is currently attached to this campaign.
lib/campaigns/creator-analytics/aggregate.ts:73: * matching `User` row (e.g. a deleted user whose connected account is still
lib/community/dashboard/__tests__/trends.stress.test.ts:25:  // Earnings now read the members' CURRENT campaign rate per connected account.
lib/community/dashboard/__tests__/trends.stress.test.ts:54:  /** Owning connected account — maps to a campaign rate via the campaign mock. */
lib/community/dashboard/__tests__/trends.stress.test.ts:94:    // member's connected accounts belong to a paying campaign.
lib/community/dashboard/__tests__/leaderboard-accounts.test.ts:60:  it("COMMUNITY (no brand id): queries connected accounts with NO campaign pin", async () => {
lib/community/dashboard/__tests__/leaderboard-accounts.test.ts:124:  it("a decorated creator with no connected accounts gets an EMPTY array", async () => {
lib/campaigns/creator-analytics/__tests__/aggregate.test.ts:8: *   whose connected account is still live on the campaign) gets a synthesized
lib/remove-creator.ts:427:  // Include disconnected accounts too: a left-behind inspiration link can point
lib/popular-creator-sync.ts:153: * A PublicCreator auto-sourced from a creator's own connected account
lib/drive/watch-folder-validation.ts:145:              "Your connected Google account cannot access this Drive folder. Check that it is shared with the connected account.",
lib/community/dashboard/__tests__/trends.test.ts:8: *  - Earnings use the CURRENT campaign rate per connected account (NOT a per-post
lib/community/dashboard/__tests__/trends.test.ts:30:  // Earnings now read the members' CURRENT campaign rate per connected account.
lib/community/dashboard/__tests__/trends.test.ts:60:  /** Owning connected account — maps to a campaign rate via the campaign mock. */
lib/community/dashboard/__tests__/trends.test.ts:210:    // Scans PlatformPost via connected accounts, never a campaignId.
lib/payout/paypal-payouts.ts:453: * instead of a brand's connected account. `credentials` comes from
lib/payout/paypal-client.ts:95: * the OAuth2 userinfo endpoint to surface the connected account email.
lib/sync/track-published-post.ts:33:  /** The connected account the post went out on. */
lib/review-link/constants.ts:39: * publish a creator's video to a live connected account with NO human decision
lib/apify/facebook-posts.ts:112: * Build a Facebook PAGE url the actor can crawl from a connected account.
lib/community/member-view/aggregate.ts:25: *    `platformPost.findMany` scan over the members' connected accounts
lib/community/member-view/aggregate.ts:125:  // from the connected accounts.
app/api/oauth/instagram/callback/route.ts:402:      connectedAccountId: account.id,
app/api/accounts/[id]/cookies/__tests__/route.test.ts:71:  mocks.prisma.connectedAccount.findFirst.mockResolvedValue(account());
lib/planner/viewer-projection.ts:25: *   - `targets` / any `connectedAccount` field (account identity + tokens)
app/api/oauth/tiktok/callback/route.ts:313:        connectedAccountId: savedAccount.id,
app/api/oauth/youtube/callback/route.ts:264:        connectedAccountId: savedAccount.id,
    // campaign (the YouTube/PFM callbacks already validate ownership).
    const ownedCampaignId =
      campaignId &&
      (await prisma.campaign.findFirst({
        where: { id: campaignId, userId: userId! },
        select: { id: true },
      }))
        ? campaignId
        : null;

    // One-account-per-user: block if this Instagram account is already
    // connected (live) to a DIFFERENT RippleUGC user — they must disconnect it
    // there first. Reconnects by the same user pass (check excludes userId).
    const claimConflict = await findConflictingClaim({
      platform: "INSTAGRAM",
      platformUserId: igUserId,
      userId: userId!,
    });
    if (claimConflict) {
      return redirectFail(req, "account_in_use");
    }

    const account = await prisma.connectedAccount.upsert({
      where: {
        userId_platform_platformUserId: {
          userId: userId!,
          platform: "INSTAGRAM",
          platformUserId: igUserId,
        },
      },
      create: {
        userId: userId!,
        platform: "INSTAGRAM",
        platformUserId: igUserId,
        username,
        accessToken: encryptedToken,
        tokenExpiresAt,
        provider: "META_DIRECT",
        ...(ownedCampaignId ? { campaignId: ownedCampaignId } : {}),
      },
      update: {
        username,
        accessToken: encryptedToken,
        tokenExpiresAt,
        disconnectedAt: null,
        provider: "META_DIRECT",
        ...(ownedCampaignId ? { campaignId: ownedCampaignId } : {}),
      },
    });

    // Merge any stale IG rows for this user that share the same handle as
    // the canonical row. Reconnects can mint a new platformUserId in edge
    // cases (app re-config, account migration), leaving duplicate cards.
    // Match is on username so legit multi-account setups stay intact.
    const dedupe = await dedupeConnectedAccounts(
      userId!,
      "INSTAGRAM",
      account.id,
      account.username,
    );
    if (dedupe.removedAccountIds.length > 0) {
      console.log(
        "[ig-oauth/callback] deduped stale rows:",
        dedupe.removedAccountIds,
        "rePointed:",
        dedupe.rePointed,
        });
        await Promise.all(
          memberships.map((m) =>
            syncBrandInspirationForCreator(m.brandId, userId!),
          ),
        );
        await syncAllGroupInspirationsForCreator(userId!);
      } catch (err: unknown) {
        console.error(
          "[ig-oauth/callback] Brand inspiration sync failed:",
          err instanceof Error ? err.message : String(err),
        );
      }
    });

    // Anti-trial-recycle: record the fingerprint; if recycled from a non-paying
    // account, the connecting account is dropped to FREE (connect still succeeds).
    const { recycled } = await recordFingerprintAndEnforce({
      platform: "INSTAGRAM",
      platformUserId: igUserId,
      userId: userId!,
    });
    if (recycled) {
      // Recycled is STILL a success — honor the validated wizard return so an
      // account-level wizard connect lands back in the wizard, not /accounts
      // (P2-1). The trial notice belongs on the wizard/accounts, never a
      // campaign page, so recycled never uses ownedCampaignId (matching the
      // prior always-/accounts behaviour for non-wizard connects). Clear cookie.
      const base = readWizardReturnCookie(req) ?? ACCOUNTS_SURFACE_PATH;
      const sep = base.includes("?") ? "&" : "?";
      const res = popupCloseOrRedirect(
        req,
        `${process.env.NEXTAUTH_URL}${base}${sep}success=instagram&notice=trial_recycled`,
        "instagram",
        true,
      );

[1mhook:[0m [2mPostToolUse[0m
[1mhook:[0m [2mPostToolUse[0m Completed
[2mcontext compacted[0m
[35m[3mcodex[0m[0m
Verdict: do not build this plan as written. Its core money claim is false, its publishing proof is incomplete, and its identity model will produce unstable or duplicate rows.

## Factual errors

- **§1 F2 — “Every `PlatformPost` can mint money” is false.** The cited path at [pay-cycle-service.ts:256](</Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/fb-account-plan/lib/pay-cycle-service.ts:256>) calculates live estimates/snapshots. Authoritative pay-cycle closure starts from published `ScheduledPost`/`PostTarget` records at [pay-cycle-service.ts:491](</Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/fb-account-plan/lib/pay-cycle-service.ts:491>). Discovery-only profile posts have neither, so they will not actually be paid. They can still inflate the finances UI and live “owed” snapshots.  
  **Do instead:** ship v1 with `excludeFromEarnings: true` and exclude discovery-only rows from live owed/finances calculations. If these posts must earn, the payout model needs a separate design.

- **§1 F8 — “exactly two” campaign slot checks is false.** The same assumption also exists in [attach-wizard-accounts.ts:120](</Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/fb-account-plan/lib/campaign/attach-wizard-accounts.ts:120>) and PFM reconcile/connect logic in [pfm-reconcile.ts](</Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/fb-account-plan/lib/providers/pfm-reconcile.ts:492>). §5 Q3 is therefore not a “two-line” change.

- **§2.2 contradicts itself.** It says “one new column,” but proposes three: `connectionMode`, `claimedProfileKey`, and `profileVerifiedAt`. §0 similarly calls failed-probe residue “one nullable column,” although `connectionMode` is non-null.

- **WP-1’s drift claim is false.** The repository’s migration README says Prisma is blind to partial unique indexes. Forgetting the raw index will not be caught by `migrate diff`.

- **WP-3’s “all eleven sites” proof is false.** The regex misses nested target writes. `/api/videos/from-drive-batch` creates nested targets at [route.ts:467](</Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/fb-account-plan/app/api/videos/from-drive-batch/route.ts:467>) and is absent from WP-3. `lib/drive/ready-attach.ts` and another `worker/index.ts` target-write region are also missing. The derived test cannot prove the claimed invariant.

- **§2.3/WP-5 does not implement its promised chooser everywhere.** The campaign page and join wizard still go directly into Facebook OAuth; only the main Accounts surface gets a specified Account/Page choice. `BatchDriveModal` is omitted entirely.

- **WP-4 refers to a campaign “start date,” but the schema has no such field.** Define an actual boundary, such as account creation/claim time or the active pay-cycle start.

- **WP-4’s “300 old videos on first run” example contradicts §4’s 50-item actor limit.** At 50 results, it cannot create 300 rows in one run—and repeated newest-first runs may never reach older posts.

- **§2.5 cannot pilot “ONE creator” with a single global boolean.** Also, several gated surfaces are client components, where a server-only `FACEBOOK_PROFILE_METRICS_ENABLED` variable is not directly usable. Use a server-returned per-user entitlement/allowlist.

## Missing failure modes / under-built design

- **§2.1 has no challenge state model.** There is nowhere to store the token, expiry, attempt status, or single-flight lock. Yet the plan creates a live account before verification. An abandoned challenge permanently occupies the partial unique key; token expiry does not release it.

- **The verification request is production-hostile.** It synchronously runs an actor whose client timeout is roughly five minutes. A Vercel route may time out while the actor continues billing, and retries/double-clicks can launch duplicate runs. Queue it or create a pending claim with an idempotency key and asynchronous status.

- **The proposed limiter likely fails open when Redis is unavailable.** A billable actor endpoint should fail closed and enforce one in-flight verification per user/profile.

- **The plan does not explicitly require `/verify` to fetch the account through the authenticated user.** That is an IDOR/data-attribution risk. Add an ownership test.

- **`claimedProfileKey` is URL syntax, not identity.** The same person can appear as a handle URL, `profile.php?id=…`, or `/people/.../{id}`. Handles can also be renamed or recycled.  
  **Do instead:** use the actor-returned stable numeric owner ID as `platformUserId`, and verify that ID on every run.

- **A vanity Page URL parses like a personal profile URL.** The actor result must prove this is a personal profile, not a Page, before creating the account.

- **Reshares can belong to another author.** WP-4 must filter every scraped item by stable author/owner ID; otherwise one creator receives another person’s posts and metrics.

- **Post identity is undefined.** `apifyItemCandidateIds` can yield different IDs for the same item across payload shapes. If one run chooses a reel ID and another a post/feedback ID, the database gets duplicates. Specify one canonical ID algorithm and test shape changes.

- **The mapper must reject non-video items.** Otherwise numeric text/photo posts can become `PlatformPost` rows and appear in video/finance views. It must also resolve whether `viewsCount` or `videoPostViewCount` is the valid metric—the fixture shows they can differ substantially.

- **The discovery cadence has no state.** “Last discovery” cannot be derived for an account returning zero posts. Q4’s consecutive-empty-run policy also needs persisted state. Add `lastAttemptAt`/empty counters, or run every eligible account daily without a due filter.

- **§4’s `take(25)` cap can starve accounts forever.** Without oldest-attempt ordering and a cursor, the same accounts may always win. It is not a budget cap—just a fairness bug. Stop the batch immediately on 402 and circuit-break on repeated 429s.

- **WP-4 omits write-time safety.** Updates must atomically honor `viewsFrozen`, relevance state, live-account ownership, and append `PostViewSnapshot` records. A read-then-upsert check is race-prone.

- **Rollback is not behavior-preserving.** Rolling application code back after APIFY accounts exist exposes them to old pickers and target-creation paths. Provide an operational rollback: disable worker and claims, detach/delete metrics-only accounts, then remove schema/indexes.

## Over-built pieces

- **§2.1 post-token challenge:** not worth v1 if these rows are categorically non-earning. Public-profile resolution plus stable actor owner ID, author matching, user acknowledgement, and database uniqueness is cheaper. If profile posts will earn, build a proper pending-claim workflow—but the current payout engine must first be redesigned.

- **§2.2 extra columns:** `claimedProfileKey` and `profileVerifiedAt` disappear with the challenge. `connectionMode` is also redundant if `provider === "APIFY_SCRAPE"` defines the capability. If a general capability abstraction is desired, keep only `connectionMode`.

- **§2.4 separate discovery semantics:** justified; page refresh cannot discover zero-post accounts. A separate scheduler is optional—one worker orchestration can run distinct page-refresh and profile-discovery cohorts.

- **§4 budget cap:** the proposed hard row cap is not worth its current complexity. Use daily cadence, a strict per-account item limit, oldest-attempt-first selection, and 402/429 circuit breaking. Add a true monthly vendor-spend breaker only if spend data supports it.

## Work-package collisions and ordering

- **WP-2 and WP-4 collide on `lib/apify/facebook-profile.ts`.** §2.4 assigns the item-to-`PlatformPost` mapper there, while WP-2 already owns that file.

- **WP-3, WP-4, and WP-6 collide on `worker/index.ts`.** WP-4 and WP-6 additionally share `worker/facebook-profile-discover.ts`.

- **WP-6’s ownership is incomplete.** Splitting Page/Profile costs requires meter dimensions and backend aggregation changes, not merely admin components. Both current jobs otherwise share the same provider/operation/model/unit key.

- **WP-0 ordering is wrong.** A red personal-profile probe should block the entire feature, not merely WP-4 while schema, routes, and UI continue being built.

- **WP-3 must precede WP-2 account creation, not only WP-4.** WP-2 already introduces live ConnectedAccount rows that target selectors can consume.

- **WP-6’s cadence, fairness, and circuit breakers belong in WP-4.** Shipping the job first and adding its safety limits later creates an unnecessary production window and guarantees file collisions.

## Sound parts

- **§0’s real actor probe and frozen fixture:** essential, provided it blocks all work and validates metric semantics, not merely field presence.
- **§1 F1 and F3–F7/F9–F12:** the main spot checks are substantially correct.
- **§2.2’s distinct APIFY provider:** correct; it prevents PFM reconciliation from claiming the account.
- **§2.4’s account-driven CREATE versus post-driven UPDATE distinction:** correct.
- **§2.1’s URL reconstruction and SSRF validation:** sound.
- **Daily discovery rather than the six-hour Page refresh cadence:** reasonable.

## The three changes that most reduce risk, ranked

1. **Make profile posts categorically non-earning in v1** and align finances, live owed snapshots, and authoritative pay-cycle closure around that rule.
2. **Replace URL/challenge identity with actor-resolved stable owner identity**, including profile-type proof, author filtering, canonical post IDs, and database-enforced idempotency.
3. **Install central server-side publishing refusal before accounts can be created**, covering every target-creation path—including nested Drive batch writes—and treat unknown capabilities as non-publishable.
[1mhook:[0m [2mStop[0m
[1mhook:[0m [2mStop[0m Completed
[2mtokens used[0m
286,826
Verdict: do not build this plan as written. Its core money claim is false, its publishing proof is incomplete, and its identity model will produce unstable or duplicate rows.

## Factual errors

- **§1 F2 — “Every `PlatformPost` can mint money” is false.** The cited path at [pay-cycle-service.ts:256](</Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/fb-account-plan/lib/pay-cycle-service.ts:256>) calculates live estimates/snapshots. Authoritative pay-cycle closure starts from published `ScheduledPost`/`PostTarget` records at [pay-cycle-service.ts:491](</Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/fb-account-plan/lib/pay-cycle-service.ts:491>). Discovery-only profile posts have neither, so they will not actually be paid. They can still inflate the finances UI and live “owed” snapshots.  
  **Do instead:** ship v1 with `excludeFromEarnings: true` and exclude discovery-only rows from live owed/finances calculations. If these posts must earn, the payout model needs a separate design.

- **§1 F8 — “exactly two” campaign slot checks is false.** The same assumption also exists in [attach-wizard-accounts.ts:120](</Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/fb-account-plan/lib/campaign/attach-wizard-accounts.ts:120>) and PFM reconcile/connect logic in [pfm-reconcile.ts](</Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/fb-account-plan/lib/providers/pfm-reconcile.ts:492>). §5 Q3 is therefore not a “two-line” change.

- **§2.2 contradicts itself.** It says “one new column,” but proposes three: `connectionMode`, `claimedProfileKey`, and `profileVerifiedAt`. §0 similarly calls failed-probe residue “one nullable column,” although `connectionMode` is non-null.

- **WP-1’s drift claim is false.** The repository’s migration README says Prisma is blind to partial unique indexes. Forgetting the raw index will not be caught by `migrate diff`.

- **WP-3’s “all eleven sites” proof is false.** The regex misses nested target writes. `/api/videos/from-drive-batch` creates nested targets at [route.ts:467](</Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/fb-account-plan/app/api/videos/from-drive-batch/route.ts:467>) and is absent from WP-3. `lib/drive/ready-attach.ts` and another `worker/index.ts` target-write region are also missing. The derived test cannot prove the claimed invariant.

- **§2.3/WP-5 does not implement its promised chooser everywhere.** The campaign page and join wizard still go directly into Facebook OAuth; only the main Accounts surface gets a specified Account/Page choice. `BatchDriveModal` is omitted entirely.

- **WP-4 refers to a campaign “start date,” but the schema has no such field.** Define an actual boundary, such as account creation/claim time or the active pay-cycle start.

- **WP-4’s “300 old videos on first run” example contradicts §4’s 50-item actor limit.** At 50 results, it cannot create 300 rows in one run—and repeated newest-first runs may never reach older posts.

- **§2.5 cannot pilot “ONE creator” with a single global boolean.** Also, several gated surfaces are client components, where a server-only `FACEBOOK_PROFILE_METRICS_ENABLED` variable is not directly usable. Use a server-returned per-user entitlement/allowlist.

## Missing failure modes / under-built design

- **§2.1 has no challenge state model.** There is nowhere to store the token, expiry, attempt status, or single-flight lock. Yet the plan creates a live account before verification. An abandoned challenge permanently occupies the partial unique key; token expiry does not release it.

- **The verification request is production-hostile.** It synchronously runs an actor whose client timeout is roughly five minutes. A Vercel route may time out while the actor continues billing, and retries/double-clicks can launch duplicate runs. Queue it or create a pending claim with an idempotency key and asynchronous status.

- **The proposed limiter likely fails open when Redis is unavailable.** A billable actor endpoint should fail closed and enforce one in-flight verification per user/profile.

- **The plan does not explicitly require `/verify` to fetch the account through the authenticated user.** That is an IDOR/data-attribution risk. Add an ownership test.

- **`claimedProfileKey` is URL syntax, not identity.** The same person can appear as a handle URL, `profile.php?id=…`, or `/people/.../{id}`. Handles can also be renamed or recycled.  
  **Do instead:** use the actor-returned stable numeric owner ID as `platformUserId`, and verify that ID on every run.

- **A vanity Page URL parses like a personal profile URL.** The actor result must prove this is a personal profile, not a Page, before creating the account.

- **Reshares can belong to another author.** WP-4 must filter every scraped item by stable author/owner ID; otherwise one creator receives another person’s posts and metrics.

- **Post identity is undefined.** `apifyItemCandidateIds` can yield different IDs for the same item across payload shapes. If one run chooses a reel ID and another a post/feedback ID, the database gets duplicates. Specify one canonical ID algorithm and test shape changes.

- **The mapper must reject non-video items.** Otherwise numeric text/photo posts can become `PlatformPost` rows and appear in video/finance views. It must also resolve whether `viewsCount` or `videoPostViewCount` is the valid metric—the fixture shows they can differ substantially.

- **The discovery cadence has no state.** “Last discovery” cannot be derived for an account returning zero posts. Q4’s consecutive-empty-run policy also needs persisted state. Add `lastAttemptAt`/empty counters, or run every eligible account daily without a due filter.

- **§4’s `take(25)` cap can starve accounts forever.** Without oldest-attempt ordering and a cursor, the same accounts may always win. It is not a budget cap—just a fairness bug. Stop the batch immediately on 402 and circuit-break on repeated 429s.

- **WP-4 omits write-time safety.** Updates must atomically honor `viewsFrozen`, relevance state, live-account ownership, and append `PostViewSnapshot` records. A read-then-upsert check is race-prone.

- **Rollback is not behavior-preserving.** Rolling application code back after APIFY accounts exist exposes them to old pickers and target-creation paths. Provide an operational rollback: disable worker and claims, detach/delete metrics-only accounts, then remove schema/indexes.

## Over-built pieces

- **§2.1 post-token challenge:** not worth v1 if these rows are categorically non-earning. Public-profile resolution plus stable actor owner ID, author matching, user acknowledgement, and database uniqueness is cheaper. If profile posts will earn, build a proper pending-claim workflow—but the current payout engine must first be redesigned.

- **§2.2 extra columns:** `claimedProfileKey` and `profileVerifiedAt` disappear with the challenge. `connectionMode` is also redundant if `provider === "APIFY_SCRAPE"` defines the capability. If a general capability abstraction is desired, keep only `connectionMode`.

- **§2.4 separate discovery semantics:** justified; page refresh cannot discover zero-post accounts. A separate scheduler is optional—one worker orchestration can run distinct page-refresh and profile-discovery cohorts.

- **§4 budget cap:** the proposed hard row cap is not worth its current complexity. Use daily cadence, a strict per-account item limit, oldest-attempt-first selection, and 402/429 circuit breaking. Add a true monthly vendor-spend breaker only if spend data supports it.

## Work-package collisions and ordering

- **WP-2 and WP-4 collide on `lib/apify/facebook-profile.ts`.** §2.4 assigns the item-to-`PlatformPost` mapper there, while WP-2 already owns that file.

- **WP-3, WP-4, and WP-6 collide on `worker/index.ts`.** WP-4 and WP-6 additionally share `worker/facebook-profile-discover.ts`.

- **WP-6’s ownership is incomplete.** Splitting Page/Profile costs requires meter dimensions and backend aggregation changes, not merely admin components. Both current jobs otherwise share the same provider/operation/model/unit key.

- **WP-0 ordering is wrong.** A red personal-profile probe should block the entire feature, not merely WP-4 while schema, routes, and UI continue being built.

- **WP-3 must precede WP-2 account creation, not only WP-4.** WP-2 already introduces live ConnectedAccount rows that target selectors can consume.

- **WP-6’s cadence, fairness, and circuit breakers belong in WP-4.** Shipping the job first and adding its safety limits later creates an unnecessary production window and guarantees file collisions.

## Sound parts

- **§0’s real actor probe and frozen fixture:** essential, provided it blocks all work and validates metric semantics, not merely field presence.
- **§1 F1 and F3–F7/F9–F12:** the main spot checks are substantially correct.
- **§2.2’s distinct APIFY provider:** correct; it prevents PFM reconciliation from claiming the account.
- **§2.4’s account-driven CREATE versus post-driven UPDATE distinction:** correct.
- **§2.1’s URL reconstruction and SSRF validation:** sound.
- **Daily discovery rather than the six-hour Page refresh cadence:** reasonable.

## The three changes that most reduce risk, ranked

1. **Make profile posts categorically non-earning in v1** and align finances, live owed snapshots, and authoritative pay-cycle closure around that rule.
2. **Replace URL/challenge identity with actor-resolved stable owner identity**, including profile-type proof, author filtering, canonical post IDs, and database-enforced idempotency.
3. **Install central server-side publishing refusal before accounts can be created**, covering every target-creation path—including nested Drive batch writes—and treat unknown capabilities as non-publishable.
