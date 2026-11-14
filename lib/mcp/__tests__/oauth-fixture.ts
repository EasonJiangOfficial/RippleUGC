import { vi } from "vitest";
const mocks = vi.hoisted(() => ({
  redis: { eval: vi.fn(), get: vi.fn(), getdel: vi.fn(), set: vi.fn() },
  afterCbs: [] as Array<() => unknown>, enqueueEmail: vi.fn(),
  rate: vi.fn(), settings: vi.fn(), session: vi.fn(), requireSession: vi.fn(), impersonation: vi.fn(),
  actor: vi.fn(), runActor: vi.fn(), staff: vi.fn(), creator: vi.fn(), coach: vi.fn(), plan: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    mcpToken: { findUnique: vi.fn(), createMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
    mcpGrant: { create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));
export { mocks };
vi.mock("next/server", async () => ({ ...(await vi.importActual<typeof import("next/server")>("next/server")), after: (cb: () => unknown) => { mocks.afterCbs.push(cb); } }));
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: mocks.enqueueEmail }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/rate-limit", () => ({ sharedRedis: () => mocks.redis, checkRateLimit: mocks.rate }));
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: mocks.settings }));
vi.mock("next-auth", () => ({ getServerSession: mocks.session }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: mocks.impersonation }));
vi.mock("@/lib/mcp/actor", () => ({ buildActorSession: mocks.actor, runAsMcpActor: mocks.runActor }));
vi.mock("@/lib/mcp/lenses", () => ({ isStaffOnly: mocks.staff, hasCreatorIdentity: mocks.creator, hasCommunityLens: mocks.coach, isPlanEligible: mocks.plan }));
export const issuer = "https://www.rippleugc.com";
export const clientId = "https://claude.ai/oauth/metadata";
export const redirectUri = "https://claude.ai/api/mcp/auth_callback";
export const user = { id: "user-1", email: "test@example.invalid", sessionsValidFrom: null, adminRole: "USER" };
export const grant = { id: "grant-1", userId: user.id, clientId, clientKind: "claude", redirectUri, scopes: ["ripple:read", "ripple:write"], resource: `${issuer}/api/mcp`, createdAt: new Date("2026-11-13T00:00:00Z"), lastUsedAt: null, revokedAt: null, revokedReason: null };
export function setupOAuth() {
  vi.resetAllMocks();
  mocks.afterCbs.length = 0;
  mocks.enqueueEmail.mockResolvedValue({ outboxId: "o1", deduped: false });
  vi.stubEnv("MCP_ISSUER", issuer);
  const store = new Map<string, string>();
  mocks.redis.get.mockImplementation(async key => store.get(key) ?? null);
  mocks.redis.getdel.mockImplementation(async key => { const value = store.get(key) ?? null; store.delete(key); return value; });
  mocks.redis.set.mockImplementation(async (key, value, ...args) => {
    const previous = store.get(key) ?? null;
    store.set(key, value);
    return args.includes("GET") ? previous : "OK";
  });
  mocks.redis.eval.mockImplementation(async (_script, keyCount, codeKey, usedKey, clientId) => {
    if (keyCount !== 2) throw new Error("Unexpected Redis script");
    const code = store.get(codeKey);
    if (code) {
      store.delete(codeKey);
      store.set(usedKey, JSON.stringify({ state: "pending", clientId: JSON.parse(code).clientId }));
      return [code, ""];
    }
    const used = store.get(usedKey);
    if (!used) return ["", ""];
    if (used.startsWith("{")) {
      const pending = JSON.parse(used);
      if (pending.clientId === clientId) store.set(usedKey, JSON.stringify({ ...pending, state: "reused" }));
      return ["", ""];
    }
    return ["", used];
  });
  mocks.rate.mockResolvedValue({ allowed: true });
  mocks.settings.mockResolvedValue({ mcpConnectorMode: "ALL" });
  const session = { user: { id: user.id }, expires: "2099-01-01" };
  mocks.session.mockResolvedValue(session);
  mocks.requireSession.mockResolvedValue({ session, userId: user.id, actingAsTarget: false });
  mocks.impersonation.mockResolvedValue(null);
  mocks.actor.mockResolvedValue(session);
  mocks.runActor.mockImplementation((_actor, fn) => fn());
  mocks.staff.mockResolvedValue(false);
  mocks.creator.mockResolvedValue(true);
  mocks.coach.mockResolvedValue(false);
  mocks.plan.mockResolvedValue(true);
  mocks.prisma.user.findUnique.mockResolvedValue(user);
  mocks.prisma.mcpGrant.create.mockResolvedValue({ ...grant });
  mocks.prisma.mcpGrant.findUnique.mockResolvedValue({ ...grant, user });
  mocks.prisma.mcpGrant.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.mcpToken.createMany.mockResolvedValue({ count: 2 });
  mocks.prisma.mcpToken.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.mcpToken.deleteMany.mockResolvedValue({ count: 0 });
  mocks.prisma.$transaction.mockImplementation(fn => fn(mocks.prisma));
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  return store;
}
export function form(path: string, fields: Record<string, string>) {
  return new Request(`${issuer}/api/mcp-oauth/${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) });
}
