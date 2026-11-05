/**
 * Tests for the pure selection helpers powering the finances bulk-select
 * UI. The helpers live in `lib/finances/selection.ts` and are exercised
 * verbatim by `app/finances/page.tsx` — so testing the helpers gives
 * confidence that the actual page reducer behaves correctly.
 */
import { describe, it, expect } from "vitest";
import {
  toggleSelection,
  selectAll,
  deselectAll,
  clearSelection,
  getMasterCheckboxState,
  buildBulkActionBody,
  bulkActionLabel,
} from "@/lib/finances/selection";

describe("finances selection — toggle", () => {
  it("adds an id that isn't in the set", () => {
    const next = toggleSelection(new Set(["a"]), "b");
    expect(next.has("a")).toBe(true);
    expect(next.has("b")).toBe(true);
    expect(next.size).toBe(2);
  });

  it("removes an id that is already selected", () => {
    const next = toggleSelection(new Set(["a", "b"]), "b");
    expect(next.has("b")).toBe(false);
    expect(next.has("a")).toBe(true);
  });

  it("returns a NEW set (does not mutate the input)", () => {
    const before = new Set(["a"]);
    const after = toggleSelection(before, "b");
    expect(after).not.toBe(before);
    expect(before.has("b")).toBe(false);
  });
});

describe("finances selection — selectAll / deselectAll", () => {
  it("selectAll adds every visible id", () => {
    const next = selectAll(new Set(), ["a", "b", "c"]);
    expect(next.size).toBe(3);
    expect(next.has("a") && next.has("b") && next.has("c")).toBe(true);
  });

  it("selectAll preserves out-of-view existing selections", () => {
    const next = selectAll(new Set(["hidden"]), ["a", "b"]);
    expect(next.has("hidden")).toBe(true);
    expect(next.size).toBe(3);
  });

  it("deselectAll only removes visible ids — hidden selections survive", () => {
    const next = deselectAll(new Set(["hidden", "a", "b"]), ["a", "b"]);
    expect(next.has("hidden")).toBe(true);
    expect(next.has("a")).toBe(false);
    expect(next.has("b")).toBe(false);
  });

  it("clearSelection returns an empty set", () => {
    expect(clearSelection().size).toBe(0);
  });

  it("selectAll with an empty visible list is a no-op", () => {
    const next = selectAll(new Set(["a"]), []);
    expect(next.size).toBe(1);
    expect(next.has("a")).toBe(true);
  });
});

describe("finances selection — master checkbox state", () => {
  it("returns 'none' when nothing visible is selected", () => {
    expect(getMasterCheckboxState(new Set(), ["a", "b"])).toBe("none");
  });

  it("returns 'all' when every visible id is selected", () => {
    expect(getMasterCheckboxState(new Set(["a", "b"]), ["a", "b"])).toBe("all");
  });

  it("returns 'some' (indeterminate) when only some are selected", () => {
    expect(getMasterCheckboxState(new Set(["a"]), ["a", "b"])).toBe("some");
  });

  it("returns 'all' when extra hidden ids are selected too", () => {
    // hidden ids shouldn't downgrade state from "all"
    expect(getMasterCheckboxState(new Set(["a", "b", "x"]), ["a", "b"])).toBe(
      "all",
    );
  });

  it("returns 'none' when the visible list is empty", () => {
    expect(getMasterCheckboxState(new Set(["x"]), [])).toBe("none");
  });
});

describe("finances selection — bulk action request body builder", () => {
  it("'default' clears the override and un-ignores", () => {
    expect(buildBulkActionBody("default", "row-1")).toEqual({
      earningId: "row-1",
      ignorePayment: false,
      paymentOverride: null,
    });
  });

  it("'ignore' sets only ignorePayment=true and leaves override untouched", () => {
    const body = buildBulkActionBody("ignore", "row-2");
    expect(body).toEqual({ earningId: "row-2", ignorePayment: true });
    expect(body.paymentOverride).toBeUndefined();
  });

  it("'unignore' sets only ignorePayment=false and leaves override untouched", () => {
    const body = buildBulkActionBody("unignore", "row-3");
    expect(body).toEqual({ earningId: "row-3", ignorePayment: false });
    expect(body.paymentOverride).toBeUndefined();
  });

  it("uses each id verbatim — special characters survive round-trip", () => {
    const body = buildBulkActionBody("default", "very/special:id?@!");
    expect(body.earningId).toBe("very/special:id?@!");
  });

  it("'setCustomPrice' stamps the rounded amount and un-ignores", () => {
    expect(buildBulkActionBody("setCustomPrice", "row-4", 7.5)).toEqual({
      earningId: "row-4",
      ignorePayment: false,
      paymentOverride: 7.5,
    });
  });

  it("'setCustomPrice' throws when amount is missing", () => {
    expect(() => buildBulkActionBody("setCustomPrice", "row-5")).toThrow(
      /non-negative/i,
    );
  });

  it("'setCustomPrice' throws on negative or non-finite amounts", () => {
    expect(() => buildBulkActionBody("setCustomPrice", "row-6", -1)).toThrow();
    expect(() =>
      buildBulkActionBody("setCustomPrice", "row-7", Number.POSITIVE_INFINITY),
    ).toThrow();
    expect(() =>
      buildBulkActionBody("setCustomPrice", "row-8", Number.NaN),
    ).toThrow();
  });
});

describe("finances selection — labels", () => {
  it("each action has a distinct user-facing label", () => {
    expect(bulkActionLabel("default")).toBe("Use default pay");
    expect(bulkActionLabel("ignore")).toBe("Ignore");
    expect(bulkActionLabel("unignore")).toBe("Un-ignore");
    expect(bulkActionLabel("setCustomPrice")).toBe("Set custom price");
  });
});

describe("buildBulkActionBody — the row's OWN deal (campaignId)", () => {
  it("every verb carries the campaignId it is given", () => {
    for (const action of ["default", "ignore", "unignore", "setCustomPrice"] as const) {
      const body = buildBulkActionBody(action, "uv-1", 12, "deal-a");
      expect(body).toMatchObject({ earningId: "uv-1", campaignId: "deal-a" });
    }
  });

  it("a row with no deal (null / undefined) sends no campaignId at all", () => {
    expect("campaignId" in buildBulkActionBody("ignore", "uv-1", undefined, null)).toBe(false);
    expect("campaignId" in buildBulkActionBody("ignore", "uv-1")).toBe(false);
  });
});
