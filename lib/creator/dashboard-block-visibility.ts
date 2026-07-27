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
  todos: true,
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

  // No org membership → nothing to defer to, org layer never restricts.
  // Otherwise: most-restrictive-wins across every org this creator belongs to.
  const orgRoadmapVisible =
    memberships.length === 0 ||
    memberships.every((m) => m.brand.showMemberDashboardRoadmap !== false);
  const orgTodosVisible =
    memberships.length === 0 ||
    memberships.every((m) => m.brand.showMemberDashboardTodos !== false);

  return {
    roadmap: orgRoadmapVisible && !(user?.hideDashboardRoadmap ?? false),
    todos: orgTodosVisible && !(user?.hideDashboardTodos ?? false),
  };
}
