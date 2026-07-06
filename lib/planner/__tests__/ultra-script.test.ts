import { describe, it, expect } from "vitest";
import { isUltraScriptDropped } from "@/lib/planner/ultra-script";

describe("isUltraScriptDropped", () => {
  it("is true when ultraScriptDroppedAt is set", () => {
    expect(isUltraScriptDropped({ ultraScriptDroppedAt: "2026-07-06T07:00:00.000Z" })).toBe(true);
    expect(isUltraScriptDropped({ ultraScriptDroppedAt: null })).toBe(false);
    expect(isUltraScriptDropped({})).toBe(false);
  });
});
