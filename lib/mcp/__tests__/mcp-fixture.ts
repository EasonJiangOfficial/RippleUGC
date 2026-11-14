import { vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    mcpToken: { findUnique: vi.fn(), deleteMany: vi.fn() },
    mcpGrant: { updateMany: vi.fn() },
  },
  rate: vi.fn(), settings: vi.fn(), creator: vi.fn(), coach: vi.fn(), plan: vi.fn(), staff: vi.fn(),
  posting: vi.fn(), allowance: vi.fn(), count: vi.fn(), community: vi.fn(), claims: vi.fn(),
}));
export { mocks };
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/auth", () => ({ authOptions: {}, loadTeamMembershipClaims: mocks.claims }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: vi.fn() }));
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: mocks.settings }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.rate, sharedRedis: vi.fn() }));
vi.mock("@/lib/community/auth", () => ({ requireCommunityLeader: mocks.community }));
vi.mock("@/lib/mcp/lenses", () => ({ hasCreatorIdentity: mocks.creator, hasCommunityLens: mocks.coach, isPlanEligible: mocks.plan, isStaffOnly: mocks.staff }));
vi.mock("@/lib/plan", async () => {
  const { PLAN_LIMITS, LEGACY_LITE_LIMITS } = await import("@/lib/plan-features");
  return {
    canCreatePost: mocks.posting, remainingPostsToday: mocks.allowance, countPostsCreatedToday: mocks.count,
    todayWindow: (now = new Date()) => {
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      return { start, end: new Date(start.getTime() + 86400000) };
    },
    planLimitsFor: (plan: string, legacy: boolean) => plan === "ADMIN" ? { postsPerDay: Infinity } :
      plan === "LITE" && legacy ? LEGACY_LITE_LIMITS : PLAN_LIMITS[plan.toLowerCase() as keyof typeof PLAN_LIMITS],
  };
});

export const issuer = "https://www.rippleugc.com";
export const rawToken = `rmcp_at_${"a".repeat(43)}`;
export function user(id = "user-1") {
  return {
    id, name: "Test creator", email: "test@example.invalid", timezone: null,
    role: "USER", orgType: "BRAND", adminRole: "USER", onboardingCompleted: true,
    isCreatorEnabled: true, isCoachingAccount: false, image: null,
    plan: "PRO", stripeSubscriptionId: "sub_test", creatorTrialAcceptedAt: null,
    creatorTrialCompletedAt: null, trialEndsAt: null, trialDecisionMade: true,
    creatorTrialGrantedAt: null, scheduledPosts: [], liteLegacyLimits: false, sessionsValidFrom: null,
  };
}
export function token(id = "user-1", scopes = ["ripple:read", "ripple:write"]) {
  return {
    kind: "ACCESS", expiresAt: new Date("2099-01-01"),
    grant: { id: `grant-${id}`, userId: id, clientKind: "claude", resource: `${issuer}/api/mcp`,
      scopes, createdAt: new Date("2026-01-01"), revokedAt: null, user: user(id) },
  };
}
export function setupMcp() {
  vi.resetAllMocks();
  vi.stubEnv("MCP_ISSUER", issuer);
  vi.stubEnv("POSTING_PAUSED", "false");
  mocks.prisma.user.findUnique.mockImplementation(async ({ where }) => user(where.id));
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(token());
  mocks.prisma.mcpGrant.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.mcpToken.deleteMany.mockResolvedValue({ count: 1 });
  mocks.settings.mockResolvedValue({ mcpConnectorMode: "ALL" });
  mocks.rate.mockResolvedValue({ allowed: true, remaining: 100, retryAfterSec: 0 });
  mocks.creator.mockResolvedValue(true);
  mocks.coach.mockResolvedValue(false);
  mocks.plan.mockResolvedValue(true);
  mocks.staff.mockResolvedValue(false);
  mocks.posting.mockResolvedValue({ allowed: true });
  mocks.count.mockResolvedValue(3);
  mocks.allowance.mockResolvedValue({ limit: 20, usedToday: 3, remaining: 17 });
  mocks.community.mockResolvedValue({ error: new Response(null, { status: 403 }) });
  mocks.claims.mockResolvedValue([]);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
}
export function request(body: unknown = { jsonrpc: "2.0", id: 1, method: "tools/list" }, headers: Record<string, string> = {}) {
  return new Request(`${issuer}/api/mcp`, {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${rawToken}`, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
export function call(name = "get_me", args: Record<string, unknown> = {}) {
  return { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
}
export async function actor(id = "user-1") {
  const { buildActorSession } = await import("../actor");
  return { userId: id, grantId: `grant-${id}`, clientKind: "claude" as const,
    scopes: ["ripple:read", "ripple:write"] as const, session: (await buildActorSession(id))! };
}
