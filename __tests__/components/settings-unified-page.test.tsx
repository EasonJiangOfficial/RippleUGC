// @vitest-environment jsdom
/**
 * Unified settings page (feature #71) — FACET COMPOSITION + STAFF CONFINEMENT.
 *
 * The one canonical /settings page composes account settings out of facet groups
 * and must render ONLY the groups a session is entitled to, in the creator →
 * brand → community order (#820). These tests pin, adversarially, exactly which
 * groups each account TYPE sees — the security-critical assertions are the STAFF
 * rows (a flagged VA / editor holding a BRAND/COMMUNITY-org membership must NOT
 * get the brand/community groups). Under the manager-inclusive gate (#71 round 2)
 * confinement no longer rests on primary role: sessionManagesBrand/CommunityOrg
 * admit only OWNER|MANAGER seats (ORG_MANAGER_ROLES) of the matching org kind, so
 * a VA / EDITOR / HEAD_EDITOR seat is excluded because its role is not in that set
 * — not because the session is role CREATOR.
 *
 * The child groups are mocked to identity markers so the unit under test is the
 * COMPOSER's gating logic; the REAL facet predicates (lib/team/workspace) run —
 * the session shapes are the ones the JWT actually carries (role / orgType /
 * isCreatorEnabled / teamMemberships), never injected booleans.
 *
 * MUTATION-SMOKE anchors (verified red, then restored):
 *   (a) widen ORG_MANAGER_ROLES to include VA/EDITOR (or drop the role check in
 *       managesOrgOfKind) → the STAFF rows (flagged VA / editor) light up the
 *       brand/community group → RED.
 *   (b) drop the `isCreatorEnabled` check on showCreatorAccountCard → the
 *       not-enabled brand-owner row shows the card → RED.
 *   (c) flip showCreator to `role === "BRAND" && ...` → pure-creator loses the
 *       creator group → RED.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
}));

// Mock the four facet groups to identity markers — we assert PRESENCE/ORDER, not
// their internals (each does its own fetching + has its own loading state).
vi.mock("@/components/settings/CreatorSettingsSections", () => ({
  CreatorSettingsSections: () => <div data-testid="creator-group" />,
}));
vi.mock("@/components/settings/BrandSettingsSections", () => ({
  BrandSettingsSections: () => <div data-testid="brand-group" />,
}));
vi.mock("@/components/settings/CommunitySettingsSections", () => ({
  CommunitySettingsSections: () => <div data-testid="community-group" />,
}));
vi.mock("@/components/settings/CreatorAccountCard", () => ({
  CreatorAccountCard: () => <div data-testid="creator-account-card" />,
}));
// The Discord link card is mounted by the PAGE, ungated, so it is mocked to a
// marker like the facet groups. Its own behaviour (the nine callback statuses,
// linked state, disconnect) is covered in
// components/settings/__tests__/DiscordConnectionCard.test.tsx.
vi.mock("@/components/settings/DiscordConnectionCard", () => ({
  DiscordConnectionCard: () => <div data-testid="discord-connection-card" />,
}));
// The partner-call card (2026-08-08) is mounted by the PAGE beside the Discord
// card and is UNGATED for the same reason: it is the destination of an
// onboarding step, so it must not sit behind a facet the stepper cannot see.
// Mocked here for the same reason as the Discord card — its own behaviour
// (including that it SELF-HIDES for plans the gate does not apply to) is
// covered in components/creator/__tests__/PartnerCallCard.test.tsx. Mocking it
// also keeps this suite free of the toast provider and the fetch it fires.
vi.mock("@/components/creator/PartnerCallCard", () => ({
  PartnerCallCard: () => <div data-testid="partner-call-card" />,
}));

import SettingsPage from "@/app/settings/page";

interface SessionUserShape {
  role?: string;
  orgType?: string;
  isCreatorEnabled?: boolean;
  teamMemberships?: { orgType?: string; role?: string }[];
}

function stubSession(
  user: SessionUserShape | undefined,
  status: "authenticated" | "loading" | "unauthenticated" = "authenticated",
) {
  mockUseSession.mockReturnValue({
    data: user === undefined ? null : { user },
    status,
  });
}

/** Which of the four markers are present, as a stable object for assertions. */
function visibleGroups() {
  return {
    creator: screen.queryByTestId("creator-group") !== null,
    card: screen.queryByTestId("creator-account-card") !== null,
    brand: screen.queryByTestId("brand-group") !== null,
    community: screen.queryByTestId("community-group") !== null,
  };
}

/** How many Discord cards the page rendered. Exactly one, or it is a bug. */
function discordCardCount() {
  return screen.queryAllByTestId("discord-connection-card").length;
}

beforeEach(() => {
  vi.clearAllMocks();
  cleanup();
});

describe("unified settings — facet matrix (present AND absent groups)", () => {
  it("PURE CREATOR: account group only", () => {
    stubSession({ role: "CREATOR", isCreatorEnabled: false, teamMemberships: [] });
    render(<SettingsPage />);
    expect(visibleGroups()).toEqual({
      creator: true,
      card: false,
      brand: false,
      community: false,
    });
  });

  it("PURE BRAND OWNER (not creator-enabled): brand group only — NO creator group, NO card", () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false });
    render(<SettingsPage />);
    expect(visibleGroups()).toEqual({
      creator: false,
      card: false,
      brand: true,
      community: false,
    });
  });

  it("COMMUNITY LEADER (not enabled): community group only — NO brand group", () => {
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: false });
    render(<SettingsPage />);
    expect(visibleGroups()).toEqual({
      creator: false,
      card: false,
      brand: false,
      community: true,
    });
  });

  it("BRAND + CREATOR (enabled brand owner): creator group + disable card + brand group", () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: true });
    render(<SettingsPage />);
    expect(visibleGroups()).toEqual({
      creator: true,
      card: true,
      brand: false,
      community: false,
    });
    fireEvent.click(screen.getByRole("tab", { name: "Brand" }));
    expect(visibleGroups()).toEqual({
      creator: false,
      card: false,
      brand: true,
      community: false,
    });
  });

  it("COMMUNITY + CREATOR (enabled community leader): creator group + disable card + community group", () => {
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: true });
    render(<SettingsPage />);
    expect(visibleGroups()).toEqual({
      creator: true,
      card: true,
      brand: false,
      community: false,
    });
    fireEvent.click(screen.getByRole("tab", { name: "Community" }));
    expect(visibleGroups()).toEqual({
      creator: false,
      card: false,
      brand: false,
      community: true,
    });
  });

  it("MANAGER of a BRAND org (role CREATOR, the populated dual account): account group + brand group", () => {
    // Manager-inclusive gate (#71 round 2): the owner-centric exclusion is
    // superseded. A MANAGER seat can already drive every org-settings API —
    // requireOrgSession (lib/brand-auth.ts) resolves any membership to teamRole
    // OWNER|MANAGER — so the UI must show the brand group to match that grant.
    // This is the real, populated "creator assigned to a brand" dual account.
    // (Staff seats EDITOR / HEAD_EDITOR / VA stay excluded — see the STAFF
    // CONFINEMENT block below.)
    stubSession({
      role: "CREATOR",
      isCreatorEnabled: false,
      teamMemberships: [{ role: "MANAGER", orgType: "BRAND" }],
    });
    render(<SettingsPage />);
    expect(visibleGroups()).toEqual({
      creator: true,
      card: false,
      brand: false,
      community: false,
    });
    fireEvent.click(screen.getByRole("tab", { name: "Brand" }));
    expect(visibleGroups()).toEqual({
      creator: false,
      card: false,
      brand: true,
      community: false,
    });
  });
});

describe("unified settings — STAFF CONFINEMENT (the security assertions)", () => {
  it("FLAGGED VA on a BRAND org: creator/account group ONLY — never the brand group", () => {
    // A flagged VA can reach /settings (middleware exempts creator pages for
    // flagged staff). Their teamMembership is BRAND-org, so the PERMISSIVE
    // sessionHasBrandAccess returns true — but showBrand uses sessionManagesBrandOrg,
    // which admits only OWNER|MANAGER seats (ORG_MANAGER_ROLES); a VA's role is not
    // in that set, so the brand group must stay hidden.
    stubSession({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [{ role: "VA", orgType: "BRAND" }],
    });
    render(<SettingsPage />);
    expect(visibleGroups()).toEqual({
      creator: true,
      card: false,
      brand: false,
      community: false,
    });
  });

  it("FLAGGED EDITOR on a COMMUNITY org: creator/account group ONLY — never the community group", () => {
    stubSession({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [{ role: "EDITOR", orgType: "COMMUNITY" }],
    });
    render(<SettingsPage />);
    expect(visibleGroups()).toEqual({
      creator: true,
      card: false,
      brand: false,
      community: false,
    });
  });

  it("FLAGGED VA holding BOTH a BRAND and a COMMUNITY membership still gets NEITHER org group", () => {
    stubSession({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [
        { role: "VA", orgType: "BRAND" },
        { role: "VA", orgType: "COMMUNITY" },
      ],
    });
    render(<SettingsPage />);
    expect(visibleGroups()).toEqual({
      creator: true,
      card: false,
      brand: false,
      community: false,
    });
  });
});

describe("unified settings — order, growth, and loading", () => {
  it("orders creator group ABOVE the brand group, with the disable card between (#820)", () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: true });
    render(<SettingsPage />);
    expect(screen.getAllByRole("tab").map((el) => el.textContent)).toEqual([
      "Creator",
      "Brand",
    ]);
    const creatorMarkers = screen.getAllByTestId(
      /creator-group|creator-account-card/,
    );
    expect(creatorMarkers.map((m) => m.getAttribute("data-testid"))).toEqual([
      "creator-group",
      "creator-account-card",
    ]);
    fireEvent.click(screen.getByRole("tab", { name: "Brand" }));
    expect(screen.getByTestId("brand-group")).toBeTruthy();
  });

  it("enabling the creator account GROWS the page: brand-only owner gains the creator group + card", () => {
    // Before: a non-enabled brand owner sees only the brand group.
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false });
    const { rerender } = render(<SettingsPage />);
    expect(visibleGroups()).toEqual({
      creator: false,
      card: false,
      brand: true,
      community: false,
    });
    // After enabling (the session claim flips): the creator group + disable card appear.
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: true });
    rerender(<SettingsPage />);
    expect(visibleGroups()).toEqual({
      creator: true,
      card: true,
      brand: false,
      community: false,
    });
    fireEvent.click(screen.getByRole("tab", { name: "Brand" }));
    expect(visibleGroups().brand).toBe(true);
  });

  it("shows a spinner (no groups) while the session is loading", () => {
    stubSession(undefined, "loading");
    render(<SettingsPage />);
    expect(visibleGroups()).toEqual({
      creator: false,
      card: false,
      brand: false,
      community: false,
    });
  });
});

describe("unified settings — the Discord link card (the callback's landing pad)", () => {
  /**
   * app/api/oauth/discord/link/callback redirects to /settings?discord=<status>
   * on ALL NINE of its outcomes, and requires only a session — not a creator
   * facet. So the card that explains those statuses must be mounted for EVERY
   * authenticated session shape, and exactly once (a second mount would be the
   * duplicate-heading bug this repo has shipped before).
   *
   * MUTATION-SMOKE anchors (verified red, then restored):
   *   (a) move <DiscordConnectionCard /> inside `showCreator && …` → the pure
   *       brand-owner and community-leader rows go to 0 → RED.
   *   (b) mount it a second time inside a facet group → the dual-account rows
   *       go to 2 → RED.
   */
  const EVERY_SESSION_SHAPE: [string, SessionUserShape][] = [
    ["pure creator", { role: "CREATOR", isCreatorEnabled: false, teamMemberships: [] }],
    ["brand owner, not creator-enabled", { role: "BRAND", orgType: "BRAND", isCreatorEnabled: false }],
    ["community leader, not enabled", { role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: false }],
    ["creator-enabled brand owner", { role: "BRAND", orgType: "BRAND", isCreatorEnabled: true }],
    ["creator-enabled community leader", { role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: true }],
    [
      "manager of a brand org",
      { role: "CREATOR", isCreatorEnabled: false, teamMemberships: [{ role: "MANAGER", orgType: "BRAND" }] },
    ],
    [
      "flagged VA on a brand org",
      { role: "CREATOR", isCreatorEnabled: true, teamMemberships: [{ role: "VA", orgType: "BRAND" }] },
    ],
  ];

  for (const [label, user] of EVERY_SESSION_SHAPE) {
    it(`renders EXACTLY ONE Discord card for: ${label}`, () => {
      stubSession(user);
      render(<SettingsPage />);
      expect(discordCardCount()).toBe(1);
    });
  }

  it("renders NO Discord card while the session is still loading", () => {
    // The loading branch returns early — nothing but the ripple loader.
    stubSession(undefined, "loading");
    render(<SettingsPage />);
    expect(discordCardCount()).toBe(0);
  });

  it("sits ABOVE the creator group, so a post-redirect status needs no scrolling", () => {
    stubSession({ role: "CREATOR", isCreatorEnabled: false, teamMemberships: [] });
    render(<SettingsPage />);
    const markers = screen.getAllByTestId(/discord-connection-card|creator-group/);
    expect(markers.map((m) => m.getAttribute("data-testid"))).toEqual([
      "discord-connection-card",
      "creator-group",
    ]);
  });
});
