/**
 * Dashboard-blocks visibility (2026-07-17 owner directive) — resolves
 * whether the "Roadmap" tab and the combined "To-dos" + "Weekly goals" tabs
 * should render on a creator's OWN /dashboard (components/creator/
 * CreatorWorkspaceHub.tsx).
 *
 * Two independent layers, ANDed together:
 *  1. ORG-level (User.showMemberDashboardRoadmap / showMemberDashboardTodos):
 *     each org (brand or community) a creator belongs to decides whether ITS
 *     members see the block at all. A creator with NO org membership has no
 *     org to defer to, so org visibility defaults true (never restricts a
 *     solo creator).
 *  2. CREATOR-level self-hide (User.hideDashboardRoadmap /
 *     hideDashboardTodos): the creator's own preference, independent of org.
 *
 * ═══ TO-DOS ARE OFF UNTIL THERE IS AN ORG (owner, 2026-08-31) ══════════════
 * Verbatim: *"For this have it hidden by default"* … *"Unless they're in an
 * org"* … *"once they join turn it on"*.
 *
 * To-dos and weekly goals are work an ORG hands a creator. A solo creator has
 * nobody to receive them from, so the panel was an empty shell on their
 * planner. `todos` therefore now requires AT LEAST ONE membership; `roadmap`
 * is unchanged (a Ripple-wide roadmap is not org-issued).
 *
 * ⚠️ LIVE, NOT STAMPED. "Once they join turn it on" is evaluated from the
 * membership rows on every read, exactly like the org-level layer already was
 * — the panel appears on the join and disappears on the leave with no field to
 * write and no join-path hook to forget. A stamped flag would need a writer at
 * every place a BrandMembership is created (invite accept, admin add, seed,
 * import) and would go wrong the first time one was missed.
 *
 * ⚠️ "NEVER CHOSE" vs "CHOSE TO HIDE" DOES NOT NEED A THIRD STATE HERE, and
 * that is worth stating because a plain boolean defaulting to false usually
 * cannot tell those apart. It does not need one because the two cases have the
 * SAME correct outcome under every combination:
 *     no org + never chose   → hidden (the org rule hides it)
 *     no org + chose to hide → hidden
 *     in org + never chose   → SHOWN — this is "once they join turn it on"
 *     in org + chose to hide → hidden, and joining does NOT override it,
 *                              because the self-hide is ANDed in after.
 * The only combination a nullable field could express and a boolean cannot is
 * "explicitly chose to SHOW while in no org", and the owner's rule hides that
 * case anyway. So `hideDashboardTodos` stays `Boolean @default(false)` and no
 * migration is needed. If the rule ever becomes "a creator can opt in without
 * an org", THAT is when the field has to become nullable.
 *
 * Multi-org creators: BrandMembership is many-to-many (a creator can belong
 * to several communities/brands — see prisma/schema.prisma comment on
 * CreatorViewSnapshot "a creator in multiple orgs"). Since /dashboard is ONE
 * global page (not org-scoped), we apply MOST-RESTRICTIVE-WINS: if ANY org
 * the creator belongs to has disabled a block, it's hidden — enabling it in
 * a different org membership never overrides another org's explicit "off".
 * This never lets org A's setting affect a DIFFERENT creator who is only a
 * member of org B (cross-tenant isolation) — it only combines multiple
 * memberships of the SAME creator.
 *
 * Distinct from the existing `roadmapEnabled` MASTER feature toggle
 * (lib/community/roadmap.ts) — that one takes the whole Roadmap system out
 * of effect (notifications, routes, progress). This module ONLY controls
 * whether the dashboard block renders; the underlying feature/data is always
 * still reachable elsewhere (community-view member tabs) regardless of these
 * flags.
 */
import { prisma } from "@/lib/prisma";
import type { DashboardBlockVisibility } from "./dashboard-block-visibility-shared";

export type { DashboardBlockVisibility } from "./dashboard-block-visibility-shared";

/** Fail-open default — matches the schema defaults (org true / creator not-hidden),
 *  so a missing user row or a caller that skips this lookup never regresses
 *  the "byte-identical until someone flips a toggle" contract. */
export const DEFAULT_DASHBOARD_BLOCK_VISIBILITY: DashboardBlockVisibility = {
  roadmap: true,
  // ⛳ `todos: false`, unlike `roadmap`. This default is what a caller sees
  // when the lookup did not happen, and the no-org creator is the majority
  // case, so failing OPEN here would flash a panel that resolves shut a moment
  // later. Hidden is both the safer and the commoner answer.
  todos: false,
};

export async function getDashboardBlockVisibility(
  creatorId: string,
): Promise<DashboardBlockVisibility> {
  const [user, memberships] = await Promise.all([
    prisma.user.findUnique({
      where: { id: creatorId },
      select: { hideDashboardRoadmap: true, hideDashboardTodos: true },
    }),
    prisma.brandMembership.findMany({
      where: { creatorId },
      select: {
        brand: {
          select: {
            showMemberDashboardRoadmap: true,
            showMemberDashboardTodos: true,
          },
        },
      },
    }),
  ]);

  // ROADMAP: no org membership → nothing to defer to, org layer never
  // restricts. Otherwise most-restrictive-wins across every org this creator
  // belongs to.
  const orgRoadmapVisible =
    memberships.length === 0 ||
    memberships.every((m) => m.brand.showMemberDashboardRoadmap !== false);
  // TO-DOS: no membership → HIDDEN (owner 2026-08-31, see the header). With
  // memberships, the same most-restrictive-wins rule as the roadmap.
  const orgTodosVisible =
    memberships.length > 0 &&
    memberships.every((m) => m.brand.showMemberDashboardTodos !== false);

  return {
    roadmap: orgRoadmapVisible && !(user?.hideDashboardRoadmap ?? false),
    todos: orgTodosVisible && !(user?.hideDashboardTodos ?? false),
  };
}
