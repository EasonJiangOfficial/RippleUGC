import { describe, expect, it } from "vitest";
import { ADMIN_TABS } from "../admin-tabs";
import { ADMIN_SECTIONS, sectionForTab, visibleAdminSections } from "../admin-navigation";

describe("five-section admin navigation", () => {
  it("maps every saved tab slug exactly once into the approved sections", () => {
    expect(ADMIN_SECTIONS.map((section) => section.label)).toEqual([
      "Overview", "People", "Work", "Money", "Platform",
    ]);
    const tabs = ADMIN_SECTIONS.flatMap((section) => section.tabs.map((tab) => tab.id));
    expect(tabs).toHaveLength(ADMIN_TABS.length);
    expect(new Set(tabs).size).toBe(ADMIN_TABS.length);
    expect(new Set(tabs)).toEqual(new Set(ADMIN_TABS));
    expect(sectionForTab("stats")?.id).toBe("overview");
    expect(sectionForTab("edit-jobs")?.id).toBe("work");
  });

  it("shows only sections containing granted tabs and preserves the portfolio switch", () => {
    expect(visibleAdminSections(["edit-jobs"], false).map((section) => section.id)).toEqual(["work"]);
    expect(visibleAdminSections(["manage", "edit-jobs"], false).map((section) => section.id)).toEqual(["people", "work"]);
    expect(visibleAdminSections(ADMIN_TABS, false).flatMap((section) => section.tabs.map((tab) => tab.id))).not.toContain("portfolio-builder");
    expect(visibleAdminSections(ADMIN_TABS, true).flatMap((section) => section.tabs.map((tab) => tab.id))).toContain("portfolio-builder");
  });

  // Owner 2026-10-21: "boosted campaigns no longer exist". The Boosted
  // accounts and Partner calls destinations went with boosted posting.
  it("has no boosted-accounts or partner-calls destination", () => {
    const ids: readonly string[] = ADMIN_TABS;
    expect(ids).not.toContain("boosted-accounts");
    expect(ids).not.toContain("partner-calls");
    const labels = ADMIN_SECTIONS.flatMap((section) => section.tabs.map((tab) => tab.label)).join(" ");
    expect(labels).not.toMatch(/boosted|partner|swello/i);
  });
});
