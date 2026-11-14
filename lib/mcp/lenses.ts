import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import { sessionIsEditor } from "@/lib/editor/session";
import { sessionIsVa } from "@/lib/va/session";
import { resolveHomeWorkspace } from "@/lib/team/workspace";
import { EFFECTIVE_PLAN_SELECT, isSoftwareFeatureEligible } from "@/lib/plan-entitlement";
import { buildActorSession, currentMcpActor, runAsMcpActor, type McpActorSession } from "./actor";

async function withActor(userId: string, check: (session: McpActorSession) => boolean | Promise<boolean>): Promise<boolean> {
  const actor = currentMcpActor();
  if (actor) {
    if (actor.userId !== userId) throw new Error("MCP lens identity must match the actor");
    return check(actor.session);
  }
  const session = await buildActorSession(userId);
  if (!session) return false;
  return runAsMcpActor({ userId, grantId: null, clientKind: "local", scopes: [], session }, () => check(session));
}

/**
 * Creator identity. `isCreatorEnabled` wins first, on purpose: a staff seat or
 * coach that an admin creator-enabled IS a creator (middleware.ts lets them
 * through the creator surfaces, and SR-14's staff table expects it). The
 * Sidebar's coach-only nav does not consult the flag; that is a nav choice,
 * not an identity rule.
 */
export function hasCreatorIdentity(userId: string): Promise<boolean> {
  return withActor(userId, ({ user }) => {
    if (user.isCreatorEnabled) return true;
    if (user.role === "BRAND" || sessionIsEditor(user) || sessionIsVa(user)) return false;
    return !(user.isCoachingAccount && resolveHomeWorkspace(user.teamMemberships ?? []));
  });
}

export function isPlanEligible(userId: string): Promise<boolean> {
  return withActor(userId, async () => {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: EFFECTIVE_PLAN_SELECT });
    return user !== null && isSoftwareFeatureEligible(user);
  });
}

export function hasCommunityLens(userId: string): Promise<boolean> {
  return withActor(userId, async () => (await requireCommunityLeader()).error === null);
}

export function isStaffOnly(userId: string): Promise<boolean> {
  return withActor(userId, ({ user }) =>
    !user.isCreatorEnabled && (sessionIsEditor(user) || sessionIsVa(user)),
  );
}
