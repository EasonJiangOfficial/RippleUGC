/**
 * Student nav allowlist — Course, Opportunities, Resources. Nothing else.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "path";
import {
  HIDDEN_STUDENT_NAV_TAB_IDS,
  STUDENT_NAV_TAB_IDS,
  isHiddenStudentNavTab,
  isStudentNavTab,
  visibleStudentNavTabs,
} from "@/lib/community/student-nav";

describe("student nav allowlist", () => {
  it("is exactly Course, Opportunities, Resources", () => {
    expect([...STUDENT_NAV_TAB_IDS]).toEqual([
      "course",
      "opportunities",
      "resources",
    ]);
  });

  it("hides Members, Roadmap, To-Dos, Weekly Goals", () => {
    expect([...HIDDEN_STUDENT_NAV_TAB_IDS]).toEqual([
      "members",
      "roadmap",
      "todos",
      "weekly-goals",
    ]);
    for (const id of HIDDEN_STUDENT_NAV_TAB_IDS) {
      expect(isStudentNavTab(id)).toBe(false);
      expect(isHiddenStudentNavTab(id)).toBe(true);
    }
  });

  it("Course fail-open, Opportunities fail-closed, Resources always on", () => {
    expect(visibleStudentNavTabs({})).toEqual(["course", "resources"]);
    expect(
      visibleStudentNavTabs({ courseEnabled: false, opportunitiesEnabled: true }),
    ).toEqual(["opportunities", "resources"]);
    expect(
      visibleStudentNavTabs({ courseEnabled: true, opportunitiesEnabled: true }),
    ).toEqual(["course", "opportunities", "resources"]);
  });

  it("is client-safe — the shared module imports nothing", () => {
    const src = readFileSync(
      path.join(__dirname, "..", "student-nav.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/^import /m);
  });
});
