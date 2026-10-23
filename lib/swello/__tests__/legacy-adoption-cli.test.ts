import { expect, it } from "vitest";
import { parseAdoptionArgs } from "../../../scripts/reconcile-swello-legacy-accounts";
it("defaults to dry-run and requires the exact apply flag", () => {
  expect(parseAdoptionArgs(["--plan", "/tmp/plan.json"])).toEqual({ path: "/tmp/plan.json", apply: false });
  expect(parseAdoptionArgs(["--plan", "/tmp/plan.json", "--apply"])).toEqual({ path: "/tmp/plan.json", apply: true });
});
it.each([[], ["--apply"], ["--plan", "--apply"], ["--plan", "p", "--force"], ["--plan", "p", "--apply", "extra"]])("refuses ambiguous invocation %j", (...args) => {
  expect(() => parseAdoptionArgs(args as string[])).toThrow();
});
