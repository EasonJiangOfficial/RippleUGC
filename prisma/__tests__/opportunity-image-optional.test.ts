/**
 * `CommunityOpportunity.imageUrl` must stay OPTIONAL and DEFAULT-LESS.
 *
 * The owner authorised exactly one additive column so a poster can attach an
 * image. A `@default` would retro-fill every existing row, which is the same
 * reasoning that keeps `User.creatorRequireApproval` a bare `Boolean?` with no
 * default — a default retro-ARMS behaviour on rows nobody opted in. Losing the
 * `?`, or gaining a `@default`, is the regression this pins.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const schema = readFileSync(join(process.cwd(), "prisma", "schema.prisma"), "utf8");

function modelBlock(name: string): string {
  const m = new RegExp(`\\nmodel ${name} \\{([\\s\\S]*?)\\n\\}`).exec(schema);
  if (!m) throw new Error(`model ${name} not found in prisma/schema.prisma`);
  return m[1];
}

describe("CommunityOpportunity.imageUrl", () => {
  const block = modelBlock("CommunityOpportunity");
  const line = block.split("\n").find((l) => /^\s*imageUrl\b/.test(l));

  it("exists", () => {
    expect(line, "CommunityOpportunity has no imageUrl column").toBeDefined();
  });

  it("is an OPTIONAL String — nothing required", () => {
    expect(line).toMatch(/^\s*imageUrl\s+String\?/);
  });

  it("carries NO @default (a default would retro-fill every existing row)", () => {
    expect(line).not.toMatch(/@default/);
  });

  it("did not turn any sibling column required", () => {
    // The additive grant: no other CommunityOpportunity column changed shape.
    for (const [col, decl] of [
      ["description", /description\s+String\?/],
      ["bonuses", /bonuses\s+String\?/],
      ["payRange", /payRange\s+String\?/],
      ["videoType", /videoType\s+String\?/],
    ] as const) {
      expect(block, `${col} changed shape`).toMatch(decl);
    }
  });
});
