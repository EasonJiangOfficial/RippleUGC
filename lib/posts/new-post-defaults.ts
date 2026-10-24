/**
 * What a **brand-new** ScheduledPost is born with.
 *
 * ─── WHY THIS IS ITS OWN MODULE ──────────────────────────────────────────────
 * It lived in `lib/approval/gate.ts` for about an hour and broke five route
 * test suites on import. Fourteen files `vi.mock("@/lib/approval/gate")` with a
 * hand-written factory, and vitest refuses a mock that is missing a real export
 * — so every one of them failed to collect. The gate is heavily mocked BECAUSE
 * it is a decision function; this is a constant, mocked by nobody, and keeping
 * the two apart is what stops a value every creation path imports from being
 * hostage to a decision function's mocks.
 *
 * They are also different questions. The gate answers *"must this post be held
 * before it publishes?"* and reads a row that already exists. This answers
 * *"what does a row start life as?"*. `postNeedsApproval` is deliberately
 * untouched by this change.
 */

/**
 * ─── APPROVAL DEFAULTS **OFF** FOR A NEW POST (owner directive, 2026-10-22) ──
 *
 * *"make require approval off by defualt instead of on"*. This SUPERSEDES the
 * earlier directive (*"This should be enabled by default on the Post Planner
 * Slide-out. It should be enabled by default and should be opt-out"*). The
 * hold is now opt-IN: a new post publishes unless the creator turns it on.
 *
 * Every creation-time toggle (single-post composer, batch composer, batch
 * panel, planner slide-out on a post with no row yet) starts from THIS value,
 * and a slide-out opened on an EXISTING post shows that row's stored value.
 *
 * ⚠️ Brand/campaign approval (`Campaign.requireApproval`, `approvalMode`) is a
 * different concept and is untouched by this flag.
 *
 * ⛔ THE DEFAULT LIVES HERE AND AT THE POINT OF CREATION — **NOT IN THE COLUMN
 * AND NOT IN THE READ PATH.** `ScheduledPost.creatorRequireApproval` is
 * `Boolean?` with NO `@default` on purpose; prisma/schema.prisma says so in six
 * places. Production holds ~6,100 NULL rows. A column default, a backfill, or a
 * read path that treats NULL as `true` would arm approval on every one of them
 * at once and stop them publishing — an outage, and precisely the one those
 * schema comments were written to prevent.
 *
 * NULL keeps meaning "nobody ever decided" and keeps behaving EXACTLY as it
 * does today: `postNeedsApproval` still requires an explicit `=== true`.
 *
 * Every path that MINTS a row writes this value explicitly instead:
 *   1. `POST /api/posts`            — composer single post + slide-out save
 *   2. `POST /api/posts/draft`      — planner "+ New video" / "Add a video"
 *   3. `POST /api/posts/batch-plan` — batch composer + the agent's confirm step
 *   4. `lib/posts/ensure-daily-rows.ts` — the daily planner fill
 *
 * Import it; never restate the literal, or the paths drift and the behaviour
 * becomes unpredictable — which is worse than no default at all.
 *
 * ⚠️ NOT the editor hold. `lib/posts/editor-hold.ts` owns that gate and is a
 * separate concept; do not conflate them.
 */
export const NEW_POST_REQUIRE_APPROVAL = false;

/**
 * ─── THE CREATOR'S OWN DEFAULT (owner, 2026-10-23) ───────────────────────────
 *
 * Settings -> My planner -> "Require approval by default"
 * (`User.requireApprovalByDefault`, default OFF). What a NEW post starts with:
 * the creator's switch when it is known, else `NEW_POST_REQUIRE_APPROVAL`.
 *
 * Pure and client-safe on purpose (this module is imported by the composer,
 * the slide-out and the batch panel): the server paths read the user row and
 * pass it in (`lib/posts/load-new-post-approval-default.ts`), the client passes
 * the profile it fetched. A brand's forced approval still wins in
 * `postNeedsApproval`; this only seeds the creator's own per-post flag.
 */
export function newPostRequireApproval(
  user: { readonly requireApprovalByDefault?: boolean | null } | null | undefined,
): boolean {
  return user?.requireApprovalByDefault ?? NEW_POST_REQUIRE_APPROVAL;
}

/**
 * The Settings row that holds that switch. Every "Require approval before
 * publishing" toggle carries a "Change default in Settings" link here; the
 * Settings page opens the creator facet, scrolls to the switch and focuses it.
 */
export const REQUIRE_APPROVAL_DEFAULT_SETTINGS_ID = "require-approval-default";
export const REQUIRE_APPROVAL_DEFAULT_SETTINGS_HREF = `/settings#${REQUIRE_APPROVAL_DEFAULT_SETTINGS_ID}`;
