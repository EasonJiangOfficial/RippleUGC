/**
 * The Auto-Poster's remembered tab (owner, 2026-09-10: *"it should remember the
 * tab the user was on before … sometimes I leave it on planner, exit and now
 * it's back on new video tab"*).
 *
 * The interesting cases are all REFUSALS to restore: the memory must lose to an
 * explicit URL, and must not spend a redirect arriving where the page already
 * is. Those are what keep the notification deep links
 * (`creatorEditRequestLink`) and the OAuth return (`?accounts=1`) working.
 */
import { describe, it, expect } from "vitest";
import {
  AUTOPOSTER_TABS,
  AUTOPOSTER_TAB_STORAGE_KEY,
  isAutoPosterTab,
  tabToRestore,
} from "@/lib/posts/autoposter-tab-memory";

describe("isAutoPosterTab", () => {
  it("accepts exactly the three tabs the page renders", () => {
    expect([...AUTOPOSTER_TABS]).toEqual(["new", "planner", "campaigns"]);
    for (const tab of AUTOPOSTER_TABS) expect(isAutoPosterTab(tab)).toBe(true);
  });

  it("rejects a retired tab, a view, and non-strings", () => {
    // Calendar is a VIEW inside Planner (D9), never a tab — a stored "calendar"
    // must not resurrect one.
    expect(isAutoPosterTab("calendar")).toBe(false);
    expect(isAutoPosterTab("")).toBe(false);
    expect(isAutoPosterTab(null)).toBe(false);
    expect(isAutoPosterTab(undefined)).toBe(false);
    expect(isAutoPosterTab(0)).toBe(false);
    expect(isAutoPosterTab({ tab: "planner" })).toBe(false);
  });
});

describe("tabToRestore", () => {
  it("restores the remembered tab when the URL carries no ?tab=", () => {
    expect(tabToRestore(null, "planner")).toBe("planner");
    expect(tabToRestore(null, "campaigns")).toBe("campaigns");
  });

  it("does NOT restore when the URL names a tab — a deep link wins", () => {
    // creatorEditRequestLink and the accounts/OAuth return both build URLs into
    // this page. Whatever they ask for beats the memory, including when the
    // memory disagrees.
    expect(tabToRestore("new", "planner")).toBeNull();
    expect(tabToRestore("planner", "campaigns")).toBeNull();
    expect(tabToRestore("campaigns", "planner")).toBeNull();
  });

  it("does not restore on a present-but-unknown ?tab= (keeps 'unknown → new')", () => {
    // The page reads an unrecognised value as "new"; the memory must not turn a
    // malformed link into a surprise redirect somewhere else.
    expect(tabToRestore("bogus", "planner")).toBeNull();
    expect(tabToRestore("", "planner")).toBeNull();
  });

  it("never redirects to 'new' — it is already the fallback", () => {
    expect(tabToRestore(null, "new")).toBeNull();
  });

  it("ignores nothing-stored and junk-stored values", () => {
    expect(tabToRestore(null, null)).toBeNull();
    expect(tabToRestore(null, "")).toBeNull();
    expect(tabToRestore(null, "calendar")).toBeNull();
    expect(tabToRestore(null, '{"tab":"planner"}')).toBeNull();
  });
});

describe("storage key", () => {
  it("is namespaced so it cannot collide with another surface's key", () => {
    expect(AUTOPOSTER_TAB_STORAGE_KEY).toBe("ripple:autoposter:tab");
  });
});
