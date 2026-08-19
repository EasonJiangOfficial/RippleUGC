/**
 * The Creators tab of Settings → "What people see" must COVER every tab the
 * creator/member community sidebar can show.
 *
 * Owner ask: *"recorded calls isnt in this you forgot to update it"* — the
 * Recorded calls row shipped with its own nav entry AND its own gateable
 * member block (`recorded-calls`, #1341), but the Creators tab's toggle grid
 * is a HAND-WRITTEN list of `<Toggle>` elements, so nothing added it there and
 * a leader could not hide the row.
 *
 * ── Why the existing guard did not catch it ────────────────────────────────
 * `lib/org/__tests__/staff-navbar-covers-owner-nav.test.ts` diffs
 * `staffNavbarItemsFor()` (the TEAM MEMBERS tab) against Sidebar.tsx's
 * `brandNavigation` / `communityNavigation` (the ORG-LEADER nav). Both of
 * those lists already had `recorded-calls`, so that test was green. The
 * CREATORS tab is a third list, over a fourth nav (the creator program
 * sidebar, `STUDENT_NAV_TAB_IDS`), and nothing diffed those two at all.
 *
 * This test closes that pair. It is a SOURCE scan rather than a render or an
 * exported array, deliberately: the toggles are hand-written JSX with
 * different backing state per row (member blocks for Dashboard / Course /
 * Recorded calls / Resources, kill keys for Roadmap / Opportunities / To-Dos /
 * Weekly Goals), so an exported "list of keys" beside the JSX would be a
 * second copy free to drift — which is exactly the failure being guarded. The
 * `data-testid` IS the rendered row, so it cannot lie.
 *
 * Both directions are pinned, same as the staff guard:
 *   - COVERAGE      — every student nav tab has a toggle.
 *   - NO DEAD SWITCH— every toggle names a tab that exists.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { STUDENT_NAV_TAB_IDS } from "@/lib/community/student-nav";

const CARD = path.join(
  process.cwd(),
  "components/settings/SidebarItemsSettingsCard.tsx",
);

/** Every `creator-sidebar-<id>-toggle` test id the Creators tab renders. */
function renderedToggleIds(): string[] {
  const source = readFileSync(CARD, "utf8");
  const ids = new Set<string>();
  for (const m of source.matchAll(/creator-sidebar-([a-z0-9-]+)-toggle/g)) {
    ids.add(m[1]);
  }
  return [...ids];
}

describe("Creators tab toggles vs the creator/member sidebar", () => {
  it("covers every tab the creator sidebar can show", () => {
    const rendered = renderedToggleIds();
    const missing = STUDENT_NAV_TAB_IDS.filter((id) => !rendered.includes(id));
    expect(missing).toEqual([]);
  });

  it("has no dead switch — every toggle names a real sidebar tab", () => {
    const dead = renderedToggleIds().filter(
      (id) => !(STUDENT_NAV_TAB_IDS as readonly string[]).includes(id),
    );
    expect(dead).toEqual([]);
  });

  it("the specific gap this closed: Recorded calls is togglable", () => {
    expect(renderedToggleIds()).toContain("recorded-calls");
  });
});
