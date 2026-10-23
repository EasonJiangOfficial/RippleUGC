import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

/**
 * Campaign list must ship `publishHandoff` and pass it to PostCard.
 * The card reads this field, not status — a handed-off row stays
 * SCHEDULED until writeback. Merge-only without this wire hides the pill.
 */
const ROOT = process.cwd();

describe("campaign list staff-handoff pill", () => {
  it("GET /api/campaigns/[id] names publishHandoff on each list row", () => {
    const src = readFileSync(
      join(ROOT, "app/api/campaigns/[id]/route.ts"),
      "utf8",
    );
    expect(src).toMatch(/publishHandoff:\s*post\.publishHandoff/);
  });

  it("the campaign page passes publishHandoff into PostCard", () => {
    const src = readFileSync(
      join(ROOT, "app/campaigns/[id]/page.tsx"),
      "utf8",
    );
    expect(src).toMatch(/publishHandoff=\{post\.publishHandoff\}/);
    expect(src).toMatch(/publishHandoff\?:\s*string \| null/);
  });
});
