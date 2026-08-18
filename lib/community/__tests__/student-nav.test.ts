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
  it("always includes Dashboard plus the gated member tabs", () => {
    expect([...STUDENT_NAV_TAB_IDS]).toEqual([
      "dashboard",
      "course",
      "recorded-calls",
      "roadmap",
      "opportunities",
      "todos",
      "weekly-goals",
      "resources",
    ]);
  });

  it("hides only the retired Members roster tab", () => {
    expect([...HIDDEN_STUDENT_NAV_TAB_IDS]).toEqual(["members"]);
    expect(isStudentNavTab("members")).toBe(false);
    expect(isHiddenStudentNavTab("members")).toBe(true);
    expect(isStudentNavTab("dashboard")).toBe(true);
    expect(isStudentNavTab("roadmap")).toBe(true);
  });

  it("Dashboard stays when every member block / course / opportunities flag is off", () => {
    expect(
      visibleStudentNavTabs({
        courseEnabled: false,
        recordedCallsEnabled: false,
        opportunitiesEnabled: false,
        roadmapEnabled: false,
        todosAndWeeklyGoalsEnabled: false,
        showMemberDashboardRoadmap: false,
        showMemberDashboardTodos: false,
      }),
    ).toEqual(["dashboard", "resources"]);
  });

  it("creator Dashboard and Resources flags hide those tabs; team flags do not", () => {
    expect(visibleStudentNavTabs({})).toEqual([
      "dashboard",
      "course",
      "recorded-calls",
      "roadmap",
      "opportunities",
      "todos",
      "weekly-goals",
      "resources",
    ]);
    expect(
      visibleStudentNavTabs({
        showMemberDashboardRoadmap: false,
        showMemberDashboardTodos: false,
        opportunitiesEnabled: true,
      }),
    ).toEqual([
      "dashboard",
      "course",
      "recorded-calls",
      "roadmap",
      "opportunities",
      "todos",
      "weekly-goals",
      "resources",
    ]);
    expect(
      visibleStudentNavTabs({
        dashboardEnabled: false,
        resourcesEnabled: false,
      }),
    ).toEqual([
      "course",
      "recorded-calls",
      "roadmap",
      "opportunities",
      "todos",
      "weekly-goals",
    ]);
  });

  it("is client-safe — the shared module imports nothing", () => {
    const src = readFileSync(
      path.join(__dirname, "..", "student-nav.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/^import /m);
  });
});
