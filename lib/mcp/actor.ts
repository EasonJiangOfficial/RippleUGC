import { AsyncLocalStorage } from "node:async_hooks";
import type { Session } from "next-auth";
import { loadTeamMembershipClaims, type TeamMembershipClaim } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export type McpClientKind = "claude" | "chatgpt" | "grok" | "cursor" | "claude-code" | "local";
export type McpScope = "ripple:read" | "ripple:write";

export type McpActorSession = Session & {
  user: NonNullable<Session["user"]> & {
    id: string;
    role: string;
    adminRole: "USER";
    adminCapabilities: string[];
    orgType: string;
    onboardingCompleted: boolean;
    isCoachingAccount: boolean;
    isCreatorEnabled: boolean;
    showNotificationBell: boolean | undefined;
    teamMemberships?: TeamMembershipClaim[];
  };
};

export interface McpActor {
  userId: string;
  grantId: string | null;
  clientKind: McpClientKind;
  scopes: readonly McpScope[];
  session: McpActorSession;
}

const actors = new AsyncLocalStorage<McpActor>();

export function currentMcpActor(): McpActor | undefined {
  return actors.getStore();
}

export function runAsMcpActor<T>(actor: McpActor, fn: () => T): T {
  if (actor.userId !== actor.session.user.id) {
    throw new Error("MCP actor and session identities must match");
  }
  return actors.run(actor, fn);
}

/** Rebuild on every request; never reuse cookie/JWT claims or admin grants. */
export async function buildActorSession(userId: string): Promise<McpActorSession | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, name: true, email: true, image: true, role: true,
      orgType: true, brandName: true, onboardingCompleted: true,
      isCoachingAccount: true, isCreatorEnabled: true, showNotificationBell: true,
    },
  });
  if (!user) return null;

  // BRAND owners carry a synthetic OWNER claim in the real NextAuth session.
  const teamMemberships = user.role === "BRAND"
    ? [{ brandId: user.id, role: "OWNER", brandName: user.brandName ?? null, orgType: user.orgType }]
    : await loadTeamMembershipClaims(userId);

  return {
    // Structural parity with NextAuth; MCP token expiry is checked separately.
    expires: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    user: {
      name: user.name, email: user.email, image: user.image ?? null,
      id: user.id, role: user.role, adminRole: "USER", adminCapabilities: [],
      orgType: user.orgType, onboardingCompleted: user.onboardingCompleted,
      isCoachingAccount: user.role === "BRAND" ? false : user.isCoachingAccount,
      isCreatorEnabled: user.isCreatorEnabled === true,
      showNotificationBell: user.role === "BRAND" ? user.showNotificationBell : undefined,
      ...(teamMemberships ? { teamMemberships } : {}),
    },
  };
}
