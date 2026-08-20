// @vitest-environment jsdom
/**
 * The Team-members tab's Navbar toggle list must COVER the owner's own org nav.
 *
 * Owner ask: *"for team members toggle it should include what owner sees too"*.
 * If the owner's nav can show a row that the Team-members tab has no toggle
 * for, a leader can neither grant nor deny it to a manager / editor / VA. That
 * was true of `settings`, which sat on the brand nav with no switch behind it.
 *
 * Both directions are pinned:
 *   - COVERAGE — every nav key the owner sees has a toggle, so a new nav row
 *     added without a toggle fails here rather than shipping ungovernable.
 *   - NO DEAD SWITCHES — every toggle names a row that org kind actually has,
 *     so a toggle for a row that does not exist fails here too.
 *
 * A GOVERNABLE SURFACE IS NO LONGER JUST A NAV ROW. The Editors and VAs pages
 * merged into TABS on the one Team page, so their nav rows are gone while their
 * `editors` / `vas` toggles stay live — those keys still gate the org's editor
 * and VA APIs and the per-person detail routes, and OrgTeamPageView omits the
 * matching tab when one is hidden. Judging "dead switch" against nav rows alone
 * would now fail on two switches that govern more than they ever did. So the
 * owner's surface is nav rows PLUS the Team page's tabs, and the Team row is
 * asserted present because it is what makes those tabs reachable at all.
 *
 * `alerts` is excluded from the diff on purpose: it has its own MASTER switch
 * on the very same card (`alertsEnabled`), which also stops the alert jobs —
 * a second per-role toggle for it would be two switches for one product.
 * `HIDEABLE_NAV_KEYS` is a different list (the CREATORS tab) and is not read
 * here.
 *
 * jsdom only so importing the Sidebar module is safe; nothing is rendered.
 */
import { describe, expect, it } from "vitest";
import { brandNavigation, communityNavigation } from "@/components/layout/Sidebar";
import { staffNavbarItemsFor } from "@/lib/org/staff-role-visibility";
import { TEAM_TABS } from "@/components/team/OrgTeamPageView";

/** Alerts is governed by its own master toggle on the same card. */
const OWN_MASTER_TOGGLE = new Set(["alerts"]);

const OWNER_NAV: Record<"brand" | "community", { key: string }[]> = {
  brand: brandNavigation,
  community: communityNavigation,
};

describe.each(["brand", "community"] as const)(
  "Team members Navbar toggles vs the owner's %s nav",
  (orgKind) => {
    const navKeys = OWNER_NAV[orgKind].map((item) => item.key);
    // Tabs on the Team page are governed surfaces too. "roster" has no toggle
    // of its own — it IS the Team row, which `team` already covers.
    const tabKeys = TEAM_TABS.filter((tab) => tab !== "roster");
    const ownerKeys = [...new Set([...navKeys, ...tabKeys])].filter(
      (key) => !OWN_MASTER_TOGGLE.has(key),
    );
    const toggleKeys = staffNavbarItemsFor(orgKind).map((item) => item.key);

    it("covers every nav row the owner sees", () => {
      const missing = ownerKeys.filter((key) => !toggleKeys.includes(key));
      expect(missing).toEqual([]);
    });

    it("has no dead switch — every toggle names a row or tab this org kind has", () => {
      const dead = toggleKeys.filter((key) => !ownerKeys.includes(key));
      expect(dead).toEqual([]);
    });

    it("keeps ONE Team row, and no separate Editors/VAs rows beside it", () => {
      expect(navKeys.filter((k) => k === "team")).toEqual(["team"]);
      expect(navKeys).not.toContain("editors");
      expect(navKeys).not.toContain("vas");
    });

    it("still governs Editors and VAs, now as tabs", () => {
      expect(toggleKeys).toEqual(expect.arrayContaining(["editors", "vas"]));
    });
  },
);

describe("the specific gap this closed", () => {
  it("Settings is on both org navs and has a toggle on both", () => {
    expect(brandNavigation.some((i) => i.key === "settings")).toBe(true);
    expect(communityNavigation.some((i) => i.key === "settings")).toBe(true);
    expect(staffNavbarItemsFor("brand").map((i) => i.key)).toContain("settings");
    expect(staffNavbarItemsFor("community").map((i) => i.key)).toContain(
      "settings",
    );
  });
});
