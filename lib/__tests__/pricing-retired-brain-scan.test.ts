import { expect, it } from "vitest";
import { PLAN_FEATURES } from "@/lib/plan-features";

it("does not advertise the retired brain scan in the plan comparison", () => {
  expect(PLAN_FEATURES.filter(row => /brain.response|AI Video Feedback/i.test(`${row.name} ${row.feature}`))).toEqual([]);
  expect(PLAN_FEATURES.some(row => row.feature === "Research agent")).toBe(true);
});

it("does not market planning slots as a plan-gated comparison row", () => {
  expect(PLAN_FEATURES.some(row => /planner runway/i.test(row.feature))).toBe(false);
  expect(PLAN_FEATURES.some(row => /Post Planner/i.test(row.feature))).toBe(false);
});
