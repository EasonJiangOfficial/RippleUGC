/**
 * GET /api/brand/invites  ⇄  GET /api/community/invites — the `viewerRole` echo.
 *
 * WHY THIS EXISTS. The shared invite card
 * (components/org/OrgInviteCreatorsCard) gates its team-level Regenerate
 * control on the seat the SERVER resolved, exactly as OrgTeamCard gates on the
 * `viewerRole` GET /api/{kind}/team returns. Before that, the control was
 * enabled for ANY brand session once a code loaded — a code being loaded is not
 * authority, whatever the route guard happens to be. (At the time the brand
 * rotate route was `requireBrandOwner`, so a brand MANAGER was shown a button
 * whose request necessarily 403'd; the 2026-08 owner decision widened that
 * route to `requireBrandManager` to match the community sibling, and the seats
 * both routes admit are pinned in
 * __tests__/api/invite-regenerate-authority-parity.test.ts. The echo this file
 * guards is unaffected either way.)
 *
 * The client half is pinned in components/org/__tests__/OrgInviteCreatorsCard.test.tsx.
 * THIS file pins the server half: each invites GET echoes the caller's own
 * resolved `teamRole` back as `viewerRole`, unmodified, for BOTH seats. Without
 * it the card silently fails closed and an owner loses a control they hold.
 *
 * NOT a permission change: `viewerRole` tells the caller only what the caller
 * already is, both GETs keep the guard they always had, and no mutation route
 * is touched.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const requireBrandSessionMock = vi.fn();
const requireCommunityLeaderMock = vi.fn();
const brandInviteFindManyMock = vi.fn(async (_args?: unknown) => [] as unknown[]);
const getOrCreateBrandCampaignMock = vi.fn(async (_id?: string) => ({
  id: "camp1",
  inviteCode: "CODE1234",
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => requireBrandSessionMock(),
}));

vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => requireCommunityLeaderMock(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandInvite: { findMany: (args: unknown) => brandInviteFindManyMock(args) },
    user: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: (id: string) => getOrCreateBrandCampaignMock(id),
}));

vi.mock("@/lib/brand-invite-email", () => ({ sendBrandInviteEmail: vi.fn() }));
vi.mock("@/lib/notification-service", () => ({ createNotification: vi.fn() }));
// The storage BARREL — every helper the invite routes could reach must come
// from here (repo convention: ~130 suites mock this module, not its internals).
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn() }));

// Import AFTER the mocks are wired.
const brandInvites = await import("@/app/api/brand/invites/route");
const communityInvites = await import("@/app/api/community/invites/route");

// ─── Fixtures ───────────────────────────────────────────────────────────────

/** The two org-authority seats `requireOrgSession` can ever resolve. */
const SEATS = ["OWNER", "MANAGER"] as const;

const LENSES = [
  {
    kind: "brand" as const,
    GET: () => brandInvites.GET(),
    grant: (teamRole: string) =>
      requireBrandSessionMock.mockResolvedValue({
        userId: "u1",
        brandId: "b1",
        teamRole,
        error: null,
      }),
  },
  {
    kind: "community" as const,
    GET: () => communityInvites.GET(),
    grant: (teamRole: string) =>
      requireCommunityLeaderMock.mockResolvedValue({
        userId: "u1",
        communityId: "b1",
        communityName: "Acme",
        teamRole,
        opportunitiesEnabled: false,
        error: null,
      }),
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  brandInviteFindManyMock.mockResolvedValue([]);
  getOrCreateBrandCampaignMock.mockResolvedValue({
    id: "camp1",
    inviteCode: "CODE1234",
  });
});

// ─── Tests ──────────────────────────────────────────────────────────────────

describe.each(LENSES)("GET /api/$kind/invites · viewerRole echo", (lens) => {
  it.each(SEATS)("echoes the server-resolved %s seat verbatim", async (seat) => {
    lens.grant(seat);

    const res = await lens.GET();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.viewerRole).toBe(seat);
    // The list itself is unchanged by the addition.
    expect(Array.isArray(body.invites)).toBe(true);
  });

  it("still refuses an unauthorized caller (the guard is untouched)", async () => {
    const forbidden = Response.json({ error: "Forbidden" }, { status: 403 });
    if (lens.kind === "brand") {
      requireBrandSessionMock.mockResolvedValue({
        userId: null,
        brandId: null,
        teamRole: null,
        error: forbidden,
      });
    } else {
      requireCommunityLeaderMock.mockResolvedValue({
        userId: null,
        communityId: null,
        communityName: null,
        teamRole: null,
        opportunitiesEnabled: false,
        error: forbidden,
      });
    }

    const res = await lens.GET();
    expect(res.status).toBe(403);
  });
});
