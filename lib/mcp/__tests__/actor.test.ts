import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "next-auth";

const mocks = vi.hoisted(() => ({
  user: vi.fn(), memberships: vi.fn(), browserSession: vi.fn(), cookie: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {
  user: { findUnique: mocks.user }, brandTeamMember: { findMany: mocks.memberships },
} }));
vi.mock("next-auth", () => ({ getServerSession: mocks.browserSession }));
vi.mock("next/headers", () => ({ cookies: () => ({ get: mocks.cookie }) }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn() }));
vi.mock("@/lib/auth/credentials", () => ({ verifyCredentials: vi.fn() }));
vi.mock("@/lib/auth/authorize-gate", () => ({ passesTwoFactorGate: vi.fn() }));
vi.mock("@/lib/auth/session-revocation", () => ({ isTokenRevoked: vi.fn() }));
vi.mock("@/lib/email/outbox", () => ({ normaliseEmail: (s: string) => s.toLowerCase() }));

import { authOptions } from "@/lib/auth";
import { buildActorSession, currentMcpActor, runAsMcpActor, type McpActor } from "../actor";
import { getAppSession } from "@/lib/auth/app-session";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { resolveActingUserId } from "@/lib/community/acting-user";
import * as effectiveUser from "@/lib/admin/effective-user";

function row(id: string, role = "CREATOR") {
  return {
    id, role, name: id, email: `${id}@example.test`, image: null,
    adminRole: "ADMIN", adminCapabilities: ["settings.security"],
    orgType: "BRAND", brandName: "Fixture", onboardingCompleted: true,
    isCoachingAccount: false, isCreatorEnabled: false, showNotificationBell: false,
  };
}

async function actor(id: string): Promise<McpActor> {
  return { userId: id, grantId: null, clientKind: "local", scopes: ["ripple:read"], session: (await buildActorSession(id))! };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  mocks.user.mockImplementation(async ({ where }) => row(where.id));
  mocks.memberships.mockResolvedValue([]);
  mocks.browserSession.mockResolvedValue(null);
});

describe("MCP actor seam", () => {
  it("isolates interleaved Promise.all tool calls through both real session seams", async () => {
    const [alice, bob] = await Promise.all([actor("alice"), actor("bob")]);
    let arrive!: () => void;
    const bothEntered = new Promise<void>((resolve) => { arrive = resolve; });
    let entered = 0;
    const call = (principal: McpActor) => runAsMcpActor(principal, async () => {
      if (++entered === 2) arrive();
      await bothEntered;
      for (let i = 0; i < 3; i++) {
        await Promise.resolve();
        expect(currentMcpActor()).toBe(principal);
        expect(await getAppSession()).toBe(principal.session);
        expect(await requireSession()).toEqual({ session: principal.session, userId: principal.userId, actingAsTarget: false, error: null });
      }
      return principal.userId;
    });
    expect(await Promise.all([call(alice), call(bob)])).toEqual(["alice", "bob"]);
    expect(currentMcpActor()).toBeUndefined();
    expect(mocks.browserSession).not.toHaveBeenCalled();
    expect(mocks.cookie).not.toHaveBeenCalled();
  });

  it("restores outer and absent contexts on rejection and synchronous throw", async () => {
    const outer = await actor("outer");
    const inner = await actor("inner");
    await runAsMcpActor(outer, async () => {
      await expect(runAsMcpActor(inner, async () => { throw new Error("failure"); })).rejects.toThrow("failure");
      expect(currentMcpActor()).toBe(outer);
      expect(() => runAsMcpActor(inner, () => { throw new Error("sync"); })).toThrow("sync");
      expect(currentMcpActor()).toBe(outer);
    });
    expect(currentMcpActor()).toBeUndefined();
    expect(() => runAsMcpActor({ ...outer, userId: "wrong" }, () => null)).toThrow("identities must match");
  });

  it("keeps unauthenticated and browser session behavior outside an actor", async () => {
    expect((await requireSession()).error?.status).toBe(401);
    const browser: Session = { user: { name: "Browser" }, expires: "future" };
    mocks.browserSession.mockResolvedValue(browser);
    const target = { user: { name: "Target" }, expires: "future" };
    const resolver = vi.spyOn(effectiveUser, "resolveEffectiveSession").mockResolvedValue({
      session: target, userId: "target", actingAsTarget: true, realAdminId: "admin",
    });
    expect(await getAppSession()).toBe(browser);
    expect(await requireSession()).toEqual({ session: target, userId: "target", actingAsTarget: true, error: null });
    expect(resolver).toHaveBeenCalledWith(browser);
    expect(mocks.browserSession).toHaveBeenCalledWith(authOptions);
  });

  it("acts as self with no cookies through the real impersonation guards", async () => {
    const principal = await actor("admin-without-admin-claims");
    await runAsMcpActor(principal, async () => {
      expect(await guardAdminImpersonation()).toBeNull();
      expect(await resolveActingUserId()).toEqual({
        actingUserId: principal.userId, sessionUserId: principal.userId,
        scopeOrgId: null, impersonating: false, leaderId: null, error: null,
      });
    });
    expect(mocks.browserSession).not.toHaveBeenCalled();
    expect(mocks.cookie).toHaveBeenCalled();
  });

  it.each(["CREATOR", "MEMBER", "BRAND"])("matches the real NextAuth session key set for %s", async (kind) => {
    const dbUser = row("user", kind === "BRAND" ? "BRAND" : "CREATOR");
    mocks.user.mockResolvedValue(dbUser);
    if (kind === "MEMBER") mocks.memberships.mockResolvedValue([
      { brandId: "org", role: "MANAGER", brand: { brandName: "Org", orgType: "COMMUNITY" } },
    ]);
    const session = (await buildActorSession("user"))!;
    // Exercise the real JWT and session callbacks, not a copied list of keys.
    const jwt = authOptions.callbacks!.jwt!;
    const token = await jwt({ token: {}, user: dbUser, account: { provider: "credentials" } } as unknown as Parameters<typeof jwt>[0]);
    const callback = authOptions.callbacks!.session!;
    const browser = await callback({
      session: { expires: session.expires, user: { name: dbUser.name, email: dbUser.email, image: dbUser.image } }, token,
    } as Parameters<typeof callback>[0]);
    expect(Object.keys(session).sort()).toEqual(Object.keys(browser).sort());
    expect(Object.keys(session.user).sort()).toEqual(Object.keys(browser.user!).sort());
    expect(session.user).toEqual({ ...browser.user, adminRole: "USER", adminCapabilities: [] });
  });

  it("rebuilds DB identity and memberships every time, and returns null after deletion", async () => {
    expect((await buildActorSession("user"))?.user.isCreatorEnabled).toBe(false);
    mocks.user.mockResolvedValue({ ...row("user"), isCreatorEnabled: true });
    mocks.memberships.mockResolvedValue([{ brandId: "org", role: "VA", brand: { brandName: null, orgType: "BRAND" } }]);
    expect((await buildActorSession("user"))?.user).toMatchObject({ isCreatorEnabled: true, teamMemberships: [{ role: "VA" }] });
    expect(mocks.user).toHaveBeenCalledTimes(2);
    expect(mocks.memberships).toHaveBeenCalledTimes(2);
    mocks.user.mockResolvedValue(null);
    expect(await buildActorSession("user")).toBeNull();
  });
});
