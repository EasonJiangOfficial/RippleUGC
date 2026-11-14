/**
 * Under an MCP actor, the org guards never honour an admin act-as cookie: the
 * identity is the token's user, as in requireSession. Outside an actor the
 * act-as swap still applies (byte-identical cookie path).
 */
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  resolveEffectiveSession: vi.fn(),
}));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: {}, loadTeamMembershipClaims: vi.fn() }));
vi.mock("@/lib/admin/effective-user", () => ({ resolveEffectiveSession: mocks.resolveEffectiveSession }));
vi.mock("@/lib/org/preview-role", () => ({ applyPreviewRoleCap: async (_id: string, _k: unknown, role: string) => role }));
vi.mock("@/lib/prisma", () => ({ prisma: { brandTeamMember: { findMany: vi.fn(async () => []) } } }));

import { requireOrgSession } from "@/lib/brand-auth";
import { runAsMcpActor, type McpActorSession } from "@/lib/mcp/actor";

const brandSession = (id: string) => ({ expires: "x", user: { id, role: "BRAND" } });

beforeEach(() => {
  vi.clearAllMocks();
  // An admin act-as claim is live: the effective session would be the TARGET's.
  mocks.resolveEffectiveSession.mockImplementation(async () => ({ session: brandSession("target-org") }));
});

it("outside an actor, a live act-as claim still swaps to the target (unchanged cookie path)", async () => {
  mocks.getServerSession.mockResolvedValue(brandSession("admin-org"));
  const r = await requireOrgSession();
  expect(r.error).toBeNull();
  expect((r as { brandId: string }).brandId).toBe("target-org");
});

it("under an MCP actor, the act-as resolver is never consulted and the token's user stays the identity", async () => {
  const session = brandSession("actor-org") as unknown as McpActorSession;
  const r = await runAsMcpActor({ userId: "actor-org", grantId: "g", clientKind: "claude", scopes: [], session }, () => requireOrgSession());
  expect(mocks.resolveEffectiveSession).not.toHaveBeenCalled();
  expect(mocks.getServerSession).not.toHaveBeenCalled();
  expect((r as { brandId: string }).brandId).toBe("actor-org");
});
