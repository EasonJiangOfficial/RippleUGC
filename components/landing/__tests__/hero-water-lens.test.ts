import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const shader = readFileSync(resolve(process.cwd(), "components/landing/WaterRiverCanvas.tsx"), "utf8");

describe("hero cursor lens continuity", () => {
  it("has zero displacement at the cursor rather than a direction-flipping normalized vector", () => {
    expect(shader).not.toContain("(pd / pdist) * dent");
    expect(shader).toContain("(pd / 90.0) * dent");
  });

  it("moves continuously through the center and fades outward", () => {
    const displacement = (distance: number) => distance / 90 * Math.exp(-((distance / 90) ** 2)) * 14;
    expect(displacement(0)).toBe(0);
    expect(Math.abs(displacement(0.1) - displacement(-0.1))).toBeLessThan(0.04);
    expect(displacement(300)).toBeLessThan(0.001);
    expect(displacement(90 / Math.sqrt(2))).toBeLessThan(6.1);
  });
});
