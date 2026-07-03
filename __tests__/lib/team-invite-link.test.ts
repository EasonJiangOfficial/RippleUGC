/**
 * Unit test — shareable staff-invite-link helper (lib/team/invite-link.ts).
 *
 * Covers the pure lifecycle-state logic (revoked/expired/exhausted/valid),
 * the role guard, and the DB helpers (create-or-rotate revokes the prior
 * active link for the same org+role; list drops revoked rows; revoke is
 * org-scoped) against a small in-memory Prisma model.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// Deterministic absolute base for the URL assertions.
vi.mock("@/lib/email/app-url", () => ({
  appUrl: () => "https://www.rippleugc.com",
}));

interface Row {
  id: string;
  brandId: string;
  role: string;
  token: string;
  createdBy: string;
  expiresAt: Date | null;
  maxUses: number | null;
  useCount: number;
  revokedAt: Date | null;
  createdAt: Date;
}

const state = vi.hoisted(() => ({ rows: [] as Row[], seq: 0 }));

function matches(where: Record<string, unknown>, r: Row): boolean {
  if (where.brandId !== undefined && r.brandId !== where.brandId) return false;
  if (where.role !== undefined && r.role !== where.role) return false;
  if (where.id !== undefined && r.id !== where.id) return false;
  if (where.revokedAt === null && r.revokedAt !== null) return false;
  return true;
}

const mockPrisma = vi.hoisted(() => ({
  teamInvite: {
    updateMany: vi.fn(
      async (args: { where: Record<string, unknown>; data: { revokedAt?: Date } }) => {
        let count = 0;
        for (const r of state.rows) {
          if (matches(args.where, r)) {
            if (args.data.revokedAt !== undefined) r.revokedAt = args.data.revokedAt;
            count++;
          }
        }
        return { count };
      },
    ),
    create: vi.fn(async (args: { data: Record<string, unknown> }) => {
      const row: Row = {
        id: `ti_${++state.seq}`,
        brandId: String(args.data.brandId),
        role: String(args.data.role),
        token: String(args.data.token),
        createdBy: String(args.data.createdBy),
        expiresAt: (args.data.expiresAt as Date | null) ?? null,
        maxUses: (args.data.maxUses as number | null) ?? null,
        useCount: 0,
        revokedAt: null,
        createdAt: new Date(Date.now() + state.seq),
      };
      state.rows.push(row);
      return row;
    }),
    findMany: vi.fn(async (args: { where: Record<string, unknown> }) =>
      state.rows
        .filter((r) => matches(args.where, r))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    ),
  },
  $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma)),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  teamInviteState,
  isTeamInviteRole,
  teamInviteUrl,
  generateInviteToken,
  createOrRotateTeamInvite,
  listTeamInvites,
  revokeTeamInvite,
} from "@/lib/team/invite-link";

beforeEach(() => {
  state.rows = [];
  state.seq = 0;
  vi.clearAllMocks();
});

describe("teamInviteState", () => {
  const base = { revokedAt: null, expiresAt: null, maxUses: null, useCount: 0 };

  it("valid when live, unexpired, under cap", () => {
    expect(teamInviteState(base)).toBe("valid");
  });
  it("revoked beats everything", () => {
    expect(
      teamInviteState({ ...base, revokedAt: new Date(), expiresAt: new Date(0) }),
    ).toBe("revoked");
  });
  it("expired when past expiry", () => {
    expect(teamInviteState({ ...base, expiresAt: new Date(Date.now() - 1000) })).toBe(
      "expired",
    );
  });
  it("exhausted when useCount >= maxUses", () => {
    expect(teamInviteState({ ...base, maxUses: 2, useCount: 2 })).toBe("exhausted");
    expect(teamInviteState({ ...base, maxUses: 2, useCount: 1 })).toBe("valid");
  });
});

describe("role guard + url", () => {
  it("accepts only EDITOR/VA/MANAGER", () => {
    expect(isTeamInviteRole("EDITOR")).toBe(true);
    expect(isTeamInviteRole("VA")).toBe(true);
    expect(isTeamInviteRole("MANAGER")).toBe(true);
    expect(isTeamInviteRole("OWNER")).toBe(false);
    expect(isTeamInviteRole("admin")).toBe(false);
  });
  it("builds an absolute url and a url-safe token", () => {
    expect(teamInviteUrl("abc")).toBe("https://www.rippleugc.com/team-invite/abc");
    const t = generateInviteToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(t.length).toBeGreaterThan(20);
  });
});

describe("createOrRotateTeamInvite", () => {
  it("revokes the prior active link for the same org+role, keeps other roles", async () => {
    await createOrRotateTeamInvite({ orgId: "org1", role: "EDITOR", createdBy: "u1" });
    await createOrRotateTeamInvite({ orgId: "org1", role: "VA", createdBy: "u1" });
    // Rotate EDITOR again → the first EDITOR link is revoked, VA untouched.
    const rotated = await createOrRotateTeamInvite({
      orgId: "org1",
      role: "EDITOR",
      createdBy: "u1",
    });

    const editorRows = state.rows.filter((r) => r.role === "EDITOR");
    expect(editorRows.length).toBe(2);
    expect(editorRows.filter((r) => r.revokedAt === null).length).toBe(1);
    expect(editorRows.find((r) => r.revokedAt === null)!.id).toBe(rotated.id);
    // VA link stays active.
    expect(state.rows.filter((r) => r.role === "VA" && r.revokedAt === null).length).toBe(1);
    expect(rotated.url).toContain("/team-invite/");
  });
});

describe("listTeamInvites", () => {
  it("returns only non-revoked links for the org", async () => {
    await createOrRotateTeamInvite({ orgId: "org1", role: "EDITOR", createdBy: "u1" });
    await createOrRotateTeamInvite({ orgId: "org1", role: "EDITOR", createdBy: "u1" }); // revokes first
    await createOrRotateTeamInvite({ orgId: "org2", role: "VA", createdBy: "u2" });

    const links = await listTeamInvites("org1");
    expect(links.length).toBe(1);
    expect(links[0].role).toBe("EDITOR");
  });
});

describe("revokeTeamInvite", () => {
  it("revokes an org's link and is a no-op cross-org", async () => {
    const link = await createOrRotateTeamInvite({
      orgId: "org1",
      role: "MANAGER",
      createdBy: "u1",
    });
    expect(await revokeTeamInvite("org2", link.id)).toBe(false); // IDOR guard
    expect(await revokeTeamInvite("org1", link.id)).toBe(true);
    expect(await revokeTeamInvite("org1", link.id)).toBe(false); // already revoked
  });
});
