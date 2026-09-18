// @vitest-environment jsdom
/**
 * /settings facet-group visibility (feature #71, dual-account fix 2026-07-17).
 *
 * The page composes creator / brand / community settings groups out of the
 * session, showing ONLY the groups the account is entitled to. The regression
 * fixed here: visibility keyed on the session's PRIMARY role (role === "BRAND")
 * instead of on ORG OWNERSHIP, so a creator-primary account that OWNS a
 * community org (a "dual account": role CREATOR + an OWNER community membership,
 * exactly what lib/auth.ts.loadTeamMembershipClaims carries onto the session)
 * never saw its community group. The load-bearing negative that the old
 * role==="BRAND" AND protected — a VA/editor/manager (non-owner) staff seat must
 * NEVER see an org group — is pinned here too.
 *
 * Each section component is stubbed to a marker so the test asserts ONLY the
 * gate decisions, never the section internals.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

// --- Controllable session mock ---------------------------------------------
let sessionState: { status: string; data: { user: unknown } | null };

vi.mock("next-auth/react", () => ({
  useSession: () => sessionState,
}));

// Stub every facet section to a marker — we assert gate decisions, not content.
// BrandSettingsSections/CommunitySettingsSections markers ALSO surface the
// `isOwner` prop they're passed (authorization-UX fix, 2026-07-22) so this
// file can pin the SECOND gate decision the page owns: not just "does the
// group render" but "does it render with the right owner/manager flag".
vi.mock("@/components/settings/CreatorSettingsSections", () => ({
  CreatorSettingsSections: () => <div data-testid="group-creator" />,
}));
vi.mock("@/components/settings/BrandSettingsSections", () => ({
  BrandSettingsSections: ({ isOwner }: { isOwner?: boolean }) => (
    <div data-testid="group-brand" data-is-owner={String(isOwner)} />
  ),
}));
vi.mock("@/components/settings/CommunitySettingsSections", () => ({
  CommunitySettingsSections: ({ isOwner }: { isOwner?: boolean }) => (
    <div data-testid="group-community" data-is-owner={String(isOwner)} />
  ),
}));
vi.mock("@/components/settings/CreatorAccountCard", () => ({
  CreatorAccountCard: () => <div data-testid="creator-account-card" />,
}));
// Mounted unconditionally by the page and outside every facet gate, so it
// renders in all of these cases. Mocked like the other children: it owns a
// router + a fetch of its own (covered by DiscordConnectionCard.test.tsx), and
// this suite is about WHICH facet groups appear, not about Discord.
vi.mock("@/components/settings/DiscordConnectionCard", () => ({
  DiscordConnectionCard: () => <div data-testid="discord-connection-card" />,
}));

// Mocked for the same reason as the Discord card above: it owns a fetch and a
// toast of its own, and this suite is about WHICH facet groups appear, not
// about the partner call. Its real behaviour — including that it SELF-HIDES
// when the gate does not apply — is covered by
// components/creator/__tests__/PartnerCallCard.test.tsx.
//
// This mock was lost in the V2 catch-up merge, which kept production's setup
// block underneath V2's partner-call assertions. Without it the unmocked
// component pulls in useToast, which throws outside a ToastProvider and takes
// every test in this file down, not just the partner-call ones.
vi.mock("@/components/creator/PartnerCallCard", () => ({
  PartnerCallCard: () => <div data-testid="partner-call-card" />,
}));

import SettingsPage from "@/app/settings/page";

const authed = (user: unknown) => ({
  status: "authenticated",
  data: { user },
});

const groups = () => ({
  creator: !!screen.queryByTestId("group-creator"),
  brand: !!screen.queryByTestId("group-brand"),
  community: !!screen.queryByTestId("group-community"),
});

function clickTab(label: string) {
  fireEvent.click(screen.getByRole("tab", { name: label }));
}

function tabLabels() {
  return screen.queryAllByRole("tab").map((el) => el.textContent);
}

const discordCards = () =>
  screen.queryAllByTestId("discord-connection-card").length;

// Membership claim shapes exactly as lib/auth.ts writes them.
const ownsCommunity = { brandId: "org-c", role: "OWNER", orgType: "COMMUNITY" };
const ownsBrand = { brandId: "org-b", role: "OWNER", orgType: "BRAND" };
const vaOfCommunity = { brandId: "org-c", role: "VA", orgType: "COMMUNITY" };
const editorOfBrand = { brandId: "org-b", role: "EDITOR", orgType: "BRAND" };
// MANAGER seats — the real, populated dual-account shape (case (a)): a creator
// assigned to a brand/community. requireOrgSession already grants these teamRole
// MANAGER, so the org-settings APIs accept them; the UI must now show the group.
const managesBrand = { brandId: "org-b", role: "MANAGER", orgType: "BRAND" };
const managesCommunity = {
  brandId: "org-c",
  role: "MANAGER",
  orgType: "COMMUNITY",
};
const card = () => !!screen.queryByTestId("creator-account-card");
const isOwnerFlag = (testId: string): string | undefined =>
  (screen.getByTestId(testId) as HTMLElement).dataset.isOwner;

describe("/settings facet groups — visibility keys on ownership", () => {
  beforeEach(() => {
    cleanup();
    window.location.hash = "";
    sessionState = { status: "authenticated", data: null };
  });

  it("1. community-owner dual account (creator-primary) → community group renders (owner repro)", () => {
    // role CREATOR (creator-primary) + an OWNER community membership.
    sessionState = authed({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [ownsCommunity],
    });
    render(<SettingsPage />);
    expect(tabLabels()).toEqual(["Creator", "Community"]);
    expect(groups().creator).toBe(true);
    expect(groups().community).toBe(false);
    clickTab("Community");
    expect(groups().community).toBe(true);
    expect(groups().creator).toBe(false);
    expect(groups().brand).toBe(false);
  });

  it("2. brand-owner dual (role BRAND, creator-enabled) → creator + brand groups both render", () => {
    sessionState = authed({
      role: "BRAND",
      orgType: "BRAND",
      isCreatorEnabled: true,
      teamMemberships: [ownsBrand],
    });
    render(<SettingsPage />);
    expect(tabLabels()).toEqual(["Creator", "Brand"]);
    expect(groups().creator).toBe(true);
    clickTab("Brand");
    expect(groups().brand).toBe(true);
    expect(groups().community).toBe(false);
  });

  it("3. brand + community owner (creator-primary, owns both) → both org groups render", () => {
    sessionState = authed({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [ownsBrand, ownsCommunity],
    });
    render(<SettingsPage />);
    expect(tabLabels()).toEqual(["Creator", "Community", "Brand"]);
    expect(groups().creator).toBe(true);
    clickTab("Community");
    expect(groups().community).toBe(true);
    clickTab("Brand");
    expect(groups().brand).toBe(true);
  });

  it("4. pure creator (no org) → creator only; brand/community absent", () => {
    sessionState = authed({ role: "CREATOR", teamMemberships: [] });
    render(<SettingsPage />);
    const g = groups();
    expect(g.creator).toBe(true);
    expect(g.brand).toBe(false);
    expect(g.community).toBe(false);
  });

  it("5. VA / editor (non-owner) of a community org → community group ABSENT (load-bearing negative)", () => {
    sessionState = authed({
      role: "CREATOR",
      teamMemberships: [vaOfCommunity],
    });
    render(<SettingsPage />);
    const g = groups();
    expect(g.community).toBe(false);
    expect(g.brand).toBe(false);
    // A VA is still a (non-brand) creator session, so the creator/account group shows.
    expect(g.creator).toBe(true);
  });

  it("6. editor of brand org B who OWNS community org A → community(A) shows, brand hidden", () => {
    sessionState = authed({
      role: "CREATOR",
      teamMemberships: [editorOfBrand, ownsCommunity],
    });
    render(<SettingsPage />);
    expect(tabLabels()).toEqual(["Creator", "Community"]);
    clickTab("Community");
    expect(groups().community).toBe(true);
    expect(groups().brand).toBe(false);
  });

  it("7. role BRAND community owner (single account) → community group renders, brand hidden", () => {
    sessionState = authed({
      role: "BRAND",
      orgType: "COMMUNITY",
      teamMemberships: [ownsCommunity],
    });
    render(<SettingsPage />);
    const g = groups();
    expect(g.community).toBe(true);
    expect(g.brand).toBe(false);
  });

  it("8. anonymous / no session → no groups render", () => {
    sessionState = { status: "unauthenticated", data: null };
    render(<SettingsPage />);
    const g = groups();
    expect(g.creator).toBe(false);
    expect(g.brand).toBe(false);
    expect(g.community).toBe(false);
  });

  it("FAILS CLOSED: an OWNER membership with a MISSING orgType grants no org group", () => {
    sessionState = authed({
      role: "CREATOR",
      teamMemberships: [{ brandId: "org-x", role: "OWNER" }],
    });
    render(<SettingsPage />);
    const g = groups();
    expect(g.brand).toBe(false);
    expect(g.community).toBe(false);
  });

  it("9. creator assigned to a brand as MANAGER (case (a)) → creator + brand groups render", () => {
    sessionState = authed({
      role: "CREATOR",
      teamMemberships: [managesBrand],
    });
    render(<SettingsPage />);
    expect(tabLabels()).toEqual(["Creator", "Brand"]);
    expect(groups().creator).toBe(true);
    clickTab("Brand");
    expect(groups().brand).toBe(true);
    expect(groups().community).toBe(false);
  });

  it("10. creator assigned to a community as MANAGER (case (a)) → creator + community groups render", () => {
    sessionState = authed({
      role: "CREATOR",
      teamMemberships: [managesCommunity],
    });
    render(<SettingsPage />);
    expect(tabLabels()).toEqual(["Creator", "Community"]);
    expect(groups().creator).toBe(true);
    clickTab("Community");
    expect(groups().community).toBe(true);
    expect(groups().brand).toBe(false);
  });

  it("11. creator-enabled BRAND owner (case (b)) → creator group + CreatorAccountCard + brand group", () => {
    sessionState = authed({
      role: "BRAND",
      orgType: "BRAND",
      isCreatorEnabled: true,
      teamMemberships: [],
    });
    render(<SettingsPage />);
    expect(tabLabels()).toEqual(["Creator", "Brand"]);
    expect(groups().creator).toBe(true);
    expect(card()).toBe(true);
    clickTab("Brand");
    expect(groups().brand).toBe(true);
    expect(groups().community).toBe(false);
  });

  it("12. BRAND owner WITHOUT creator-enabled → org group ONLY (no creator group, no card)", () => {
    sessionState = authed({
      role: "BRAND",
      orgType: "BRAND",
      isCreatorEnabled: false,
      teamMemberships: [],
    });
    render(<SettingsPage />);
    const g = groups();
    expect(g.creator).toBe(false);
    expect(g.brand).toBe(true);
    expect(g.community).toBe(false);
    expect(card()).toBe(false);
  });

  it("13b. OWNER + STUDENT of the SAME community (2026-08-18 report) → BOTH settings groups render", () => {
    // "if im both sutdent and owner, I should see settings for both".
    // The student half is a BrandMembership, which carries no session claim —
    // it is the plain non-BRAND session that yields the account/creator group.
    // The owner half is the OWNER seat. Both groups must be reachable at once,
    // which is what this pins; the sidebar half of the same report (a Settings
    // row on the community nav) is pinned in
    // components/layout/__tests__/sidebar-owner-nav.test.tsx.
    sessionState = authed({
      role: "CREATOR",
      teamMemberships: [ownsCommunity],
    });
    render(<SettingsPage />);
    expect(tabLabels()).toEqual(["Creator", "Community"]);
    expect(groups().creator).toBe(true);
    clickTab("Community");
    expect(groups().community).toBe(true);
    expect(isOwnerFlag("group-community")).toBe("true");
  });

  it("13. MANAGER of a community who is ALSO assigned to a brand → BOTH org groups render", () => {
    sessionState = authed({
      role: "CREATOR",
      teamMemberships: [managesBrand, managesCommunity],
    });
    render(<SettingsPage />);
    expect(tabLabels()).toEqual(["Creator", "Community", "Brand"]);
    expect(groups().creator).toBe(true);
    clickTab("Community");
    expect(groups().community).toBe(true);
    clickTab("Brand");
    expect(groups().brand).toBe(true);
  });
});

describe("/settings facet groups — isOwner prop (authorization-UX fix, 2026-07-22)", () => {
  // The group renders for OWNER *or* MANAGER (tests above), but several cards
  // INSIDE each group stay owner-only server-side — BrandSettingsSections /
  // CommunitySettingsSections need to know WHICH one they're rendering for.
  const isOwnerOf = (testId: string): string | undefined =>
    (screen.getByTestId(testId) as HTMLElement).dataset.isOwner;

  beforeEach(() => {
    cleanup();
    sessionState = { status: "authenticated", data: null };
  });

  it("role BRAND (org's own record) → isOwner=true for its own group", () => {
    sessionState = authed({
      role: "BRAND",
      orgType: "BRAND",
      teamMemberships: [ownsBrand],
    });
    render(<SettingsPage />);
    expect(isOwnerOf("group-brand")).toBe("true");
  });

  it("creator-primary OWNER seat on a brand → isOwner=true", () => {
    sessionState = authed({
      role: "CREATOR",
      teamMemberships: [ownsBrand],
    });
    render(<SettingsPage />);
    clickTab("Brand");
    expect(isOwnerOf("group-brand")).toBe("true");
  });

  it("creator-primary MANAGER seat on a brand → isOwner=false (the fixed gap)", () => {
    sessionState = authed({
      role: "CREATOR",
      teamMemberships: [managesBrand],
    });
    render(<SettingsPage />);
    clickTab("Brand");
    expect(isOwnerOf("group-brand")).toBe("false");
  });

  it("role BRAND community owner (own record) → isOwner=true for its community group", () => {
    sessionState = authed({
      role: "BRAND",
      orgType: "COMMUNITY",
      teamMemberships: [ownsCommunity],
    });
    render(<SettingsPage />);
    expect(isOwnerOf("group-community")).toBe("true");
  });

  it("creator-primary MANAGER seat on a community → isOwner=false (the fixed gap)", () => {
    sessionState = authed({
      role: "CREATOR",
      teamMemberships: [managesCommunity],
    });
    render(<SettingsPage />);
    clickTab("Community");
    expect(isOwnerOf("group-community")).toBe("false");
  });

  it("dual seats — OWNER of brand, MANAGER of community — each group gets ITS OWN independent flag", () => {
    sessionState = authed({
      role: "CREATOR",
      teamMemberships: [ownsBrand, managesCommunity],
    });
    render(<SettingsPage />);
    clickTab("Brand");
    expect(isOwnerOf("group-brand")).toBe("true");
    clickTab("Community");
    expect(isOwnerOf("group-community")).toBe("false");
  });

  it("uses a wide centered page shell", () => {
    sessionState = authed({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [ownsCommunity],
    });
    render(<SettingsPage />);
    expect(screen.getByTestId("settings-page").className).toContain("max-w-6xl");
  });
});

describe("/settings — the Discord identity-link card is NOT a facet", () => {
  /**
   * `app/api/oauth/discord/link/callback` requires only a session and lands
   * EVERY outcome on /settings?discord=<status>. So the card that explains
   * those statuses has to render for a session shape that has no creator
   * group at all — a pure brand owner, a VA — or those creators complete a
   * flow and are told nothing.
   *
   * MUTATION-SMOKE (verified red, then restored): gate the mount on
   * `showCreator` and rows 2/3 below go to 0 → RED.
   */
  beforeEach(() => {
    cleanup();
    sessionState = { status: "authenticated", data: null };
  });

  it("1. renders for a pure creator", () => {
    sessionState = authed({ role: "CREATOR", teamMemberships: [] });
    render(<SettingsPage />);
    expect(discordCards()).toBe(1);
  });

  it("2. renders for a BRAND owner who has NO creator group", () => {
    sessionState = authed({
      role: "BRAND",
      orgType: "BRAND",
      isCreatorEnabled: false,
    });
    render(<SettingsPage />);
    expect(groups().creator).toBe(false);
    expect(discordCards()).toBe(1);
  });

  it("3. renders for a VA staff seat (confined, but still a linkable account)", () => {
    sessionState = authed({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [vaOfCommunity],
    });
    render(<SettingsPage />);
    expect(groups().community).toBe(false);
    expect(discordCards()).toBe(1);
  });

  it("4. renders EXACTLY ONCE on a dual account (never twice)", () => {
    sessionState = authed({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [ownsBrand, ownsCommunity],
    });
    render(<SettingsPage />);
    expect(tabLabels()).toEqual(["Creator", "Community", "Brand"]);
    expect(groups().creator).toBe(true);
    clickTab("Community");
    expect(groups().community).toBe(true);
    clickTab("Brand");
    expect(groups().brand).toBe(true);
    expect(discordCards()).toBe(1);
  });

  it("5. does NOT render while the session is loading", () => {
    sessionState = { status: "loading", data: null };
    render(<SettingsPage />);
    expect(discordCards()).toBe(0);
  });
});

describe("/settings — the partner-call card is mounted ONCE, ungated", () => {
  /**
   * The forced partner-call step's href is /settings, so the card has to be
   * reachable from the same session shapes the Discord card is — and it must
   * never render twice on a dual account (the duplicate-heading class of bug
   * that has bitten this repo before).
   *
   * It is SELF-HIDING rather than facet-gated: the component itself returns
   * null unless the API says the gate applies, which is the only place that
   * knows the session's effective plan. Gating the MOUNT on `showCreator`
   * would be a second, weaker copy of that rule in a place that cannot see
   * the plan.
   */
  const partnerCallCards = () =>
    screen.queryAllByTestId("partner-call-card").length;

  beforeEach(() => {
    cleanup();
    sessionState = { status: "authenticated", data: null };
  });

  it("renders for a pure creator", () => {
    sessionState = authed({ role: "CREATOR", teamMemberships: [] });
    render(<SettingsPage />);
    expect(partnerCallCards()).toBe(1);
  });

  it("renders EXACTLY ONCE on a dual account (never twice)", () => {
    sessionState = authed({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [ownsBrand, ownsCommunity],
    });
    render(<SettingsPage />);
    expect(partnerCallCards()).toBe(1);
  });

  it("does NOT render while the session is loading", () => {
    sessionState = { status: "loading", data: null };
    render(<SettingsPage />);
    expect(partnerCallCards()).toBe(0);
  });
});

describe("/settings#emails from an unsubscribe email", () => {
  beforeEach(() => {
    cleanup();
    window.location.hash = "#emails";
  });
  afterEach(() => {
    window.location.hash = "";
  });

  it("opens the creator facet so Email notifications is on screen", () => {
    sessionState = authed({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [ownsCommunity],
    });
    render(<SettingsPage />);
    expect(groups().creator).toBe(true);
    expect(groups().community).toBe(false);
  });
});
