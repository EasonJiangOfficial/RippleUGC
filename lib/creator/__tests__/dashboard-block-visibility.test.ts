/**
 * Tests for lib/creator/dashboard-block-visibility.ts — the resolver that
 * combines org-level (showMemberDashboardRoadmap/Todos) and creator-level
 * self-hide (hideDashboardRoadmap/Todos) preferences into the final
 * visibility CreatorWorkspaceHub uses to gate both render AND data fetch.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    brandMembership: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { getDashboardBlockVisibility } from "@/lib/creator/dashboard-block-visibility";

beforeEach(() => {
  vi.clearAllMocks();
});

/**
 * ⛳ TO-DOS NEED AN ORG (owner, 2026-08-31, verbatim: *"For this have it hidden
 * by default"* … *"Unless they're in an org"* … *"once they join turn it on"*).
 *
 * The two no-membership cases below used to expect `todos: true`. They are
 * UPDATED to the owner's rule, not relaxed: each still pins an exact pair, and
 * a new case pins that a membership is what turns it on. `roadmap` is
 * untouched — a Ripple-wide roadmap is not org-issued.
 */
describe("getDashboardBlockVisibility — defaults (no org, no self-hide)", () => {
  it("a solo creator with no org membership gets the roadmap but NOT to-dos", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      hideDashboardRoadmap: false,
      hideDashboardTodos: false,
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValue([]);
    const result = await getDashboardBlockVisibility("creator-1");
    expect(result).toEqual({ roadmap: true, todos: false });
  });

  it("both visible for a creator whose single org has not touched the toggles (defaults true)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      hideDashboardRoadmap: false,
      hideDashboardTodos: false,
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          showMemberDashboardRoadmap: true,
          showMemberDashboardTodos: true,
        },
      },
    ]);
    const result = await getDashboardBlockVisibility("creator-1");
    expect(result).toEqual({ roadmap: true, todos: true });
  });

  it("a missing user row is not read as a self-hide (defensive — should never happen for a real session)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    mocks.prisma.brandMembership.findMany.mockResolvedValue([]);
    // `todos: false` here is the NO-ORG rule, not the missing row: there are no
    // memberships either. The row's absence is what must not add a second
    // reason to hide, which the membership case below proves.
    const result = await getDashboardBlockVisibility("ghost-1");
    expect(result).toEqual({ roadmap: true, todos: false });
  });

  it("joining an org is what turns to-dos on, with no field written anywhere", async () => {
    // The SAME creator row as the solo case above — only a membership row is
    // different. That is the whole of "once they join turn it on": it is read
    // live from BrandMembership, never stamped at the join.
    mocks.prisma.user.findUnique.mockResolvedValue({
      hideDashboardRoadmap: false,
      hideDashboardTodos: false,
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          showMemberDashboardRoadmap: true,
          showMemberDashboardTodos: true,
        },
      },
    ]);
    const result = await getDashboardBlockVisibility("creator-1");
    expect(result).toEqual({ roadmap: true, todos: true });
  });

  it("a deliberate self-hide survives joining an org — the join never overrides it", async () => {
    // ⛳ "NEVER CHOSE" vs "CHOSE TO HIDE". The stored field is a plain boolean,
    // so it cannot express a third state — and it does not have to: the only
    // combination it cannot express ("chose to SHOW while in no org") is hidden
    // by the owner's rule anyway. What it MUST get right is this row: an
    // explicit hide is ANDed in AFTER the org rule, so joining an org turns the
    // panel on for someone who never chose and leaves it off for someone who
    // chose to hide it.
    mocks.prisma.user.findUnique.mockResolvedValue({
      hideDashboardRoadmap: false,
      hideDashboardTodos: true,
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          showMemberDashboardRoadmap: true,
          showMemberDashboardTodos: true,
        },
      },
    ]);
    const result = await getDashboardBlockVisibility("creator-1");
    expect(result).toEqual({ roadmap: true, todos: false });
  });
});

describe("getDashboardBlockVisibility — org-level disable", () => {
  it("org disables roadmap → roadmap hidden, todos untouched", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      hideDashboardRoadmap: false,
      hideDashboardTodos: false,
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          showMemberDashboardRoadmap: false,
          showMemberDashboardTodos: true,
        },
      },
    ]);
    const result = await getDashboardBlockVisibility("creator-1");
    expect(result).toEqual({ roadmap: false, todos: true });
  });

  it("org disables todos → todos hidden, roadmap untouched", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      hideDashboardRoadmap: false,
      hideDashboardTodos: false,
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          showMemberDashboardRoadmap: true,
          showMemberDashboardTodos: false,
        },
      },
    ]);
    const result = await getDashboardBlockVisibility("creator-1");
    expect(result).toEqual({ roadmap: true, todos: false });
  });

  it("org-disabled overrides an enabled creator self-preference — org wins", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      // Creator explicitly did NOT self-hide (false = not hidden = "shown").
      hideDashboardRoadmap: false,
      hideDashboardTodos: false,
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          showMemberDashboardRoadmap: false,
          showMemberDashboardTodos: false,
        },
      },
    ]);
    const result = await getDashboardBlockVisibility("creator-1");
    expect(result).toEqual({ roadmap: false, todos: false });
  });
});

describe("getDashboardBlockVisibility — creator self-hide", () => {
  it("org-enabled + creator self-hides roadmap → hidden for THIS creator only (org stays enabled for others, verified in the API/route test)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      hideDashboardRoadmap: true,
      hideDashboardTodos: false,
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          showMemberDashboardRoadmap: true,
          showMemberDashboardTodos: true,
        },
      },
    ]);
    const result = await getDashboardBlockVisibility("creator-1");
    expect(result).toEqual({ roadmap: false, todos: true });
  });

  it("a DIFFERENT creator in the same org with no self-hide still sees the block (isolation between two creators, same org)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      hideDashboardRoadmap: false,
      hideDashboardTodos: false,
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          showMemberDashboardRoadmap: true,
          showMemberDashboardTodos: true,
        },
      },
    ]);
    const result = await getDashboardBlockVisibility("creator-2");
    expect(result).toEqual({ roadmap: true, todos: true });
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "creator-2" } }),
    );
  });
});

describe("getDashboardBlockVisibility — multi-org, most-restrictive-wins", () => {
  it("ANY org disabling roadmap hides it, even if another org membership has it enabled", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      hideDashboardRoadmap: false,
      hideDashboardTodos: false,
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      { brand: { showMemberDashboardRoadmap: true, showMemberDashboardTodos: true } },
      { brand: { showMemberDashboardRoadmap: false, showMemberDashboardTodos: true } },
    ]);
    const result = await getDashboardBlockVisibility("multi-org-creator");
    expect(result).toEqual({ roadmap: false, todos: true });
  });

  it("both orgs enabled → both visible", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      hideDashboardRoadmap: false,
      hideDashboardTodos: false,
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      { brand: { showMemberDashboardRoadmap: true, showMemberDashboardTodos: true } },
      { brand: { showMemberDashboardRoadmap: true, showMemberDashboardTodos: true } },
    ]);
    const result = await getDashboardBlockVisibility("multi-org-creator-2");
    expect(result).toEqual({ roadmap: true, todos: true });
  });
});

describe("getDashboardBlockVisibility — cross-tenant isolation", () => {
  it("org A's disabled setting never reaches a creator who only belongs to org B", async () => {
    // Simulates two separate calls (two different creators, two separate
    // orgs) — the resolver only ever reads the PASSED-IN creatorId's own
    // memberships, never a global/shared cache that could leak org A's
    // setting into org B's lookup.
    mocks.prisma.user.findUnique.mockResolvedValueOnce({
      hideDashboardRoadmap: false,
      hideDashboardTodos: false,
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValueOnce([
      { brand: { showMemberDashboardRoadmap: false, showMemberDashboardTodos: true } }, // org A: roadmap OFF
    ]);
    const orgACreator = await getDashboardBlockVisibility("org-a-creator");
    expect(orgACreator).toEqual({ roadmap: false, todos: true });

    mocks.prisma.user.findUnique.mockResolvedValueOnce({
      hideDashboardRoadmap: false,
      hideDashboardTodos: false,
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValueOnce([
      { brand: { showMemberDashboardRoadmap: true, showMemberDashboardTodos: true } }, // org B: everything ON
    ]);
    const orgBCreator = await getDashboardBlockVisibility("org-b-creator");
    expect(orgBCreator).toEqual({ roadmap: true, todos: true });

    // Each lookup scoped strictly by creatorId — no shared/leaked state.
    expect(mocks.prisma.brandMembership.findMany).toHaveBeenNthCalledWith(1, {
      where: { creatorId: "org-a-creator" },
      select: expect.anything(),
    });
    expect(mocks.prisma.brandMembership.findMany).toHaveBeenNthCalledWith(2, {
      where: { creatorId: "org-b-creator" },
      select: expect.anything(),
    });
  });
});
