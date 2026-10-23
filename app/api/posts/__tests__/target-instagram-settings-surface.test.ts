import { expect, it } from "vitest";
import { readFileSync } from "node:fs";

it("GET /api/posts explicitly projects each target's Instagram crosspost setting", () => {
  const source = readFileSync("app/api/posts/route.ts", "utf8");
  const targetSelect = source.slice(source.indexOf("const plannerInclude"), source.indexOf("plannedEditRequests:", source.indexOf("const plannerInclude")));
  expect(targetSelect).toContain("igFacebookCrosspost: true");
});
