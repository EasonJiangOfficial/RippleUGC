// @vitest-environment jsdom
/**
 * app/community-view/[communityId]/page.tsx — SERVER authorization before ANY
 * org field is read (codex finding 13).
 *
 * The page previously read `User.brandColors` with NO auth. It now:
 *   1. requires a session (impersonation-aware) — else notFound();
 *   2. verifies the target is a real role=BRAND, orgType=COMMUNITY org (select
 *      role/orgType ONLY — no sensitive fields yet) — else notFound();
 *   3. requires a live BrandMembership for the acting user — else notFound();
 *   4. ONLY THEN reads brandColors + opportunitiesEnabled and hands the flag to
 *      CommunityMemberTabs.
 *
 * These tests prove the ORDER: a non-member / unauthenticated / foreign viewer
 * is denied with notFound() and the sensitive org-field read (the findUnique
 * that selects brandColors/opportunitiesEnabled) is NEVER reached — a non-member
 * gets denied, not org data, and never learns the opportunitiesEnabled flag.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

class NotFoundError extends Error {
  constructor() {
    super("NEXT_NOT_FOUND");
    this.name = "NotFoundError";
  }
}
const notFoundMock = vi.fn(() => {
  throw new NotFoundError();
});
vi.mock("next/navigation", () => ({
  notFound: () => notFoundMock(),
}));

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
  },
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: mocks.resolveActingUserId,
}));
vi.mock("@/lib/brand-theme", () => ({
  parseBrandThemeColors: () => null,
}));
vi.mock("@/components/brand/BrandThemeStyle", () => ({
  BrandThemeStyle: () => null,
}));

// Capture the props CommunityMemberTabs receives (the SSR-validated flag).
const tabsProps: {
  communityId?: string;
  opportunitiesEnabled?: boolean;
  courseEnabled?: boolean;
}[] = [];
vi.mock("@/components/community/CommunityMemberTabs", () => ({
  CommunityMemberTabs: (props: {
    communityId: string;
    opportunitiesEnabled?: boolean;
    courseEnabled?: boolean;
  }) => {
    tabsProps.push(props);
    return (
      <div
        data-testid="member-tabs"
        data-opportunities={String(props.opportunitiesEnabled)}
        data-course={String(props.courseEnabled)}
      />
    );
  },
}));

import CommunityMemberViewPage from "@/app/community-view/[communityId]/page";

/** True iff the sensitive org-field read (brandColors/opportunitiesEnabled)
 *  was ever issued. */
function sensitiveFieldReadIssued(): boolean {
  return mocks.prisma.user.findUnique.mock.calls.some((c) => {
    const select = (c[0] as { select?: Record<string, unknown> })?.select;
    return Boolean(select && "brandColors" in select);
  });
}

function seedSession(userId: string | null) {
  if (userId === null) {
    mocks.requireSession.mockResolvedValue({
      userId: null,
      error: new Response("unauthorized", { status: 401 }),
    });
    return;
  }
  mocks.requireSession.mockResolvedValue({ userId, error: null });
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: userId,
    impersonating: false,
    error: null,
  });
}

/** Org existence/type query returns `orgRow`; sensitive query returns the flag. */
function seedOrg(
  orgRow: { role: string; orgType: string } | null,
  opportunitiesEnabled = true,
  // Per-block member visibility (owner, 2026-08-08). Read on the SAME sensitive
  // query as brandColors/opportunitiesEnabled — so the ordering guard below
  // covers it for free: a non-member never learns which blocks are hidden.
  hiddenMemberBlocks: string[] = [],
) {
  mocks.prisma.user.findUnique.mockImplementation(
    (args: { select?: Record<string, unknown> }) => {
      if (args.select && "brandColors" in args.select) {
        return Promise.resolve({
          brandColors: { primary: "#111111", secondary: "#222222" },
          opportunitiesEnabled,
          hiddenMemberBlocks,
          showMemberCommunityAnalytics: true,
        });
      }
      return Promise.resolve(orgRow);
    },
  );
}

function seedMembership(present: boolean) {
  mocks.prisma.brandMembership.findUnique.mockResolvedValue(
    present ? { id: "m-1" } : null,
  );
}

async function renderPage(communityId = "community-A") {
  const el = await CommunityMemberViewPage({
    params: Promise.resolve({ communityId }),
  });
  render(el);
}

beforeEach(() => {
  vi.clearAllMocks();
  tabsProps.length = 0;
  notFoundMock.mockImplementation(() => {
    throw new NotFoundError();
  });
});

describe("member page authorization — denial paths never read org data", () => {
  it("UNAUTHENTICATED → notFound(); no org query is ever issued", async () => {
    seedSession(null);
    seedOrg({ role: "BRAND", orgType: "COMMUNITY" });
    seedMembership(true);
    await expect(renderPage()).rejects.toThrow(NotFoundError);
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
    expect(sensitiveFieldReadIssued()).toBe(false);
  });

  it("NON-MEMBER → notFound() AFTER the membership check but BEFORE the org-field read", async () => {
    seedSession("stranger");
    seedOrg({ role: "BRAND", orgType: "COMMUNITY" });
    seedMembership(false);
    await expect(renderPage()).rejects.toThrow(NotFoundError);
    // membership WAS checked (the authorization ran)...
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          brandId_creatorId: {
            brandId: "community-A",
            creatorId: "stranger",
          },
        },
      }),
    );
    // ...but the sensitive brandColors/opportunitiesEnabled read was NEVER made.
    expect(sensitiveFieldReadIssued()).toBe(false);
  });

  it("a MEMBER of community B cannot see community A (no membership on A) → notFound(), no org data", async () => {
    seedSession("member-of-B");
    seedOrg({ role: "BRAND", orgType: "COMMUNITY" });
    // A's membership lookup for this user returns null (they only belong to B).
    seedMembership(false);
    await expect(renderPage("community-A")).rejects.toThrow(NotFoundError);
    expect(sensitiveFieldReadIssued()).toBe(false);
  });

  it("a NON-COMMUNITY / role-mismatch org → notFound() before membership OR field read", async () => {
    seedSession("someone");
    seedOrg({ role: "BRAND", orgType: "BRAND" }); // a brand, not a community
    seedMembership(true);
    await expect(renderPage()).rejects.toThrow(NotFoundError);
    // Rejected at the type check — membership never queried, no org data read.
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
    expect(sensitiveFieldReadIssued()).toBe(false);
  });
});

describe("T10 (CJ-7): impersonation is reconciled against the URL community", () => {
  /** Seed a live session whose impersonation is bound to `leaderId`. */
  function seedImpersonation(actingUserId: string, leaderId: string) {
    mocks.requireSession.mockResolvedValue({ userId: "leader-session", error: null });
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId,
      impersonating: true,
      leaderId,
      error: null,
    });
  }

  it("leader of A 'viewing as' M cannot render community B → notFound() before ANY org read", async () => {
    seedImpersonation("member-shared", "community-A");
    seedOrg({ role: "BRAND", orgType: "COMMUNITY" }); // would admit — but never reached
    seedMembership(true);

    await expect(renderPage("community-B")).rejects.toThrow(NotFoundError);
    // The reconcile short-circuits ahead of the org type read.
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
    expect(sensitiveFieldReadIssued()).toBe(false);
  });

  it("leader of A 'viewing as' M CAN render community A (the impersonation's own community)", async () => {
    seedImpersonation("member-shared", "community-A");
    seedOrg({ role: "BRAND", orgType: "COMMUNITY" }, true);
    seedMembership(true);

    await renderPage("community-A");
    expect(screen.getByTestId("member-tabs")).toBeTruthy();
    expect(tabsProps.at(-1)?.opportunitiesEnabled).toBe(true);
  });

  it("M's OWN (non-impersonated) access to any of their communities is never reconciled", async () => {
    seedSession("member-1"); // impersonating:false
    seedOrg({ role: "BRAND", orgType: "COMMUNITY" }, true);
    seedMembership(true);
    await renderPage("community-B");
    expect(screen.getByTestId("member-tabs")).toBeTruthy();
  });
});

describe("member page authorization — a verified member is admitted with the validated flag", () => {
  it("flag OFF → CommunityMemberTabs receives opportunitiesEnabled=false", async () => {
    seedSession("member-1");
    seedOrg({ role: "BRAND", orgType: "COMMUNITY" }, false);
    seedMembership(true);
    await renderPage();
    expect(screen.getByTestId("member-tabs")).toBeTruthy();
    expect(tabsProps.at(-1)?.opportunitiesEnabled).toBe(false);
    // The sensitive read HAPPENED — but only after auth passed.
    expect(sensitiveFieldReadIssued()).toBe(true);
  });

  it("flag ON → CommunityMemberTabs receives opportunitiesEnabled=true", async () => {
    seedSession("member-1");
    seedOrg({ role: "BRAND", orgType: "COMMUNITY" }, true);
    seedMembership(true);
    await renderPage();
    expect(tabsProps.at(-1)?.opportunitiesEnabled).toBe(true);
  });

  // ── Per-block member visibility (owner, 2026-08-08) ──────────────────────
  it("course block hidden → CommunityMemberTabs receives courseEnabled=false", async () => {
    seedSession("member-1");
    seedOrg({ role: "BRAND", orgType: "COMMUNITY" }, true, ["course"]);
    seedMembership(true);
    await renderPage();
    expect(tabsProps.at(-1)?.courseEnabled).toBe(false);
  });

  it("nothing hidden → courseEnabled=true (today's behaviour by default)", async () => {
    seedSession("member-1");
    seedOrg({ role: "BRAND", orgType: "COMMUNITY" }, true, []);
    seedMembership(true);
    await renderPage();
    expect(tabsProps.at(-1)?.courseEnabled).toBe(true);
  });

  it("a PAYLOAD-only block (leaderboard) never gates the Course tab", async () => {
    seedSession("member-1");
    seedOrg({ role: "BRAND", orgType: "COMMUNITY" }, true, ["leaderboard"]);
    seedMembership(true);
    await renderPage();
    expect(tabsProps.at(-1)?.courseEnabled).toBe(true);
  });

  it("?tab=roadmap 404s when the Features Roadmap kill is off", async () => {
    seedSession("member-1");
    mocks.prisma.user.findUnique.mockImplementation(
      (args: { select?: Record<string, unknown> }) => {
        if (args.select && "brandColors" in args.select) {
          return Promise.resolve({
            brandColors: { primary: "#111111", secondary: "#222222" },
            opportunitiesEnabled: true,
            hiddenMemberBlocks: [],
            showMemberCommunityAnalytics: true,
            showMemberDashboardRoadmap: true,
            showMemberDashboardTodos: true,
            roadmapEnabled: false,
            todosAndWeeklyGoalsEnabled: true,
          });
        }
        return Promise.resolve({ role: "BRAND", orgType: "COMMUNITY" });
      },
    );
    seedMembership(true);
    await expect(
      CommunityMemberViewPage({
        params: Promise.resolve({ communityId: "community-A" }),
        searchParams: Promise.resolve({ tab: "roadmap" }),
      }),
    ).rejects.toThrow(NotFoundError);
  });

  it("?tab=dashboard 404s when the Dashboard member block is off", async () => {
    seedSession("member-1");
    mocks.prisma.user.findUnique.mockImplementation(
      (args: { select?: Record<string, unknown> }) => {
        if (args.select && "brandColors" in args.select) {
          return Promise.resolve({
            brandColors: { primary: "#111111", secondary: "#222222" },
            opportunitiesEnabled: true,
            hiddenMemberBlocks: ["dashboard"],
            showMemberCommunityAnalytics: true,
            showMemberDashboardRoadmap: true,
            showMemberDashboardTodos: true,
            roadmapEnabled: true,
            todosAndWeeklyGoalsEnabled: true,
          });
        }
        return Promise.resolve({ role: "BRAND", orgType: "COMMUNITY" });
      },
    );
    seedMembership(true);
    await expect(
      CommunityMemberViewPage({
        params: Promise.resolve({ communityId: "community-A" }),
        searchParams: Promise.resolve({ tab: "dashboard" }),
      }),
    ).rejects.toThrow(NotFoundError);
  });

  it("the block columns ride the SAME post-auth query (no extra round trip)", async () => {
    seedSession("member-1");
    seedOrg({ role: "BRAND", orgType: "COMMUNITY" }, true, ["course"]);
    seedMembership(true);
    await renderPage();
    const sensitive = mocks.prisma.user.findUnique.mock.calls.filter((c) => {
      const select = (c[0] as { select?: Record<string, unknown> })?.select;
      return Boolean(select && "brandColors" in select);
    });
    expect(sensitive.length).toBe(1);
    const select = (sensitive[0][0] as { select: Record<string, unknown> })
      .select;
    expect(select.hiddenMemberBlocks).toBe(true);
    expect(select.showMemberCommunityAnalytics).toBe(true);
  });
});
