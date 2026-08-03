/**
 * D2 wiring guard — the flat drop path must NOT reach `rebalanceSection`.
 *
 * `buildFlatDropRebalancePlan` (lib/planner/sort-order.ts) is unit-tested for
 * its arithmetic in lib/planner/__tests__/flat-order-persistence.test.ts, but
 * arithmetic nobody CALLS fixes nothing: the live defect was that
 * `handleDragEnd`'s `needsRebalance` branch unconditionally re-stamped a single
 * section with `(n-i)*REBALANCE_STEP`, re-introducing the exact cross-section
 * rank collisions the flat seed exists to prevent.
 *
 * PostPlannerTable is a ~3k-line dnd-kit component with no render harness in
 * this suite, so this is a source-scan regression test — the same pattern as
 * `__tests__/components/redesign-w2-glasscard-retired.test.ts`. It pins the
 * BRANCH, not the arithmetic: in the drop-path rebalance, the flat
 * (`groupModeRef.current === "none"`) case must be handled, and handled BEFORE
 * the per-section fallback. Deleting or inverting that branch turns this red.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const TABLE = path.join(
  process.cwd(),
  "components",
  "posts",
  "PostPlannerTable.tsx",
);

const src = readFileSync(TABLE, "utf8");

/**
 * The LAST `if (needsRebalance) {` in the file is the same-section row-drop
 * path — the only one reachable in flat mode (a flat drop that would change
 * phase is refused earlier with a toast, and a flat cross-campaign drop is
 * refused too, so the two "drop at top of destination" branches above are
 * grouped-only).
 */
function dropPathRebalanceBlock(): string {
  const idx = src.lastIndexOf("if (needsRebalance) {");
  expect(idx, "handleDragEnd must still have a needsRebalance branch").toBeGreaterThan(-1);
  return src.slice(idx, idx + 1_600);
}

describe("PostPlannerTable — flat drops rebalance globally, not per-section", () => {
  it("branches on the flat discriminator inside the drop-path rebalance", () => {
    expect(dropPathRebalanceBlock()).toContain('groupModeRef.current === "none"');
  });

  it("routes the flat case to the global plan BEFORE the per-section fallback", () => {
    const block = dropPathRebalanceBlock();
    const flatIdx = block.indexOf("rebalanceFlatGlobally(");
    const sectionIdx = block.indexOf("rebalanceSection(");
    expect(flatIdx, "flat drops must call rebalanceFlatGlobally").toBeGreaterThan(-1);
    expect(sectionIdx, "grouped drops must still call rebalanceSection").toBeGreaterThan(-1);
    expect(flatIdx).toBeLessThan(sectionIdx);
  });

  it("derives the flat plan from the pure, unit-tested primitive", () => {
    expect(src).toContain("buildFlatDropRebalancePlan");
    // …and the global helper must be reached through it, not by re-deriving
    // per-section ranks in the component.
    expect(src).toContain("const rebalanceFlatGlobally = useCallback(");
  });

  it("keeps rebalanceFlatGlobally in handleDragEnd's dependency list", () => {
    // A stale closure here would silently rebalance against a pre-drop
    // snapshot — the same class of bug Codex P1.2 fixed for sectionRowsFor.
    expect(src).toContain("      rebalanceFlatGlobally,");
  });

  it("still guards the re-stamped ids against the 15s poll", () => {
    const idx = src.indexOf("const rebalanceFlatGlobally = useCallback(");
    const body = src.slice(idx, idx + 2_400);
    expect(body).toContain("pendingSortOrderRef.current.add(id)");
    expect(body).toContain("pendingSortOrderRef.current.delete(id)");
    expect(body).toContain("fetchSeq.current += 1");
  });

  it("keeps the GROUPED seed on the grouped path and the flat seed on the flat path", () => {
    const idx = src.indexOf("const seedCustomOrderFromDisplayed = useCallback(");
    expect(idx).toBeGreaterThan(-1);
    const body = src.slice(idx, idx + 900);
    expect(body).toContain('groupModeRef.current === "none"');
    const flatIdx = body.indexOf("buildFlatCustomOrderSeed(");
    const groupedIdx = body.indexOf("buildCustomOrderSeed(");
    expect(flatIdx).toBeGreaterThan(-1);
    expect(groupedIdx).toBeGreaterThan(-1);
    expect(flatIdx).toBeLessThan(groupedIdx);
  });
});
