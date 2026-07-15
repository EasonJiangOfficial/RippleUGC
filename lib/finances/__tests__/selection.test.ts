/**
 * Tests for the finances bulk-selection brand-lock partition (money-safety F6).
 *
 * The server 403s any creator bulk verb (except un-exclude) that would erase or
 * overwrite a brand-set payout; the client pre-filters those rows so a mixed
 * batch never produces confusing partial failures.
 */
import { describe, it, expect } from "vitest";
import { partitionBulkTargetsByBrandLock } from "@/lib/finances/selection";

const LOCKED = new Set(["a", "c"]); // a and c were set by the brand

describe("partitionBulkTargetsByBrandLock", () => {
  it("removes brand-locked ids from an IGNORE batch", () => {
    const { allowed, blocked } = partitionBulkTargetsByBrandLock(
      ["a", "b", "c", "d"],
      LOCKED,
      "ignore",
    );
    expect(allowed).toEqual(["b", "d"]);
    expect(blocked).toEqual(["a", "c"]);
  });

  it("removes brand-locked ids from a DEFAULT (reset) batch", () => {
    const { allowed, blocked } = partitionBulkTargetsByBrandLock(
      ["a", "b"],
      LOCKED,
      "default",
    );
    expect(allowed).toEqual(["b"]);
    expect(blocked).toEqual(["a"]);
  });

  it("removes brand-locked ids from a setCustomPrice batch", () => {
    const { allowed, blocked } = partitionBulkTargetsByBrandLock(
      ["a", "b", "c"],
      LOCKED,
      "setCustomPrice",
    );
    expect(allowed).toEqual(["b"]);
    expect(blocked).toEqual(["a", "c"]);
  });

  it("KEEPS brand-locked ids for un-exclude (restoring the brand's payout is allowed)", () => {
    const { allowed, blocked } = partitionBulkTargetsByBrandLock(
      ["a", "b", "c"],
      LOCKED,
      "unignore",
    );
    expect(allowed).toEqual(["a", "b", "c"]);
    expect(blocked).toEqual([]);
  });

  it("blocks the WHOLE batch when every selected row is brand-locked (ignore)", () => {
    const { allowed, blocked } = partitionBulkTargetsByBrandLock(
      ["a", "c"],
      LOCKED,
      "ignore",
    );
    expect(allowed).toEqual([]);
    expect(blocked).toEqual(["a", "c"]);
  });

  it("passes everything through when nothing is brand-locked", () => {
    const { allowed, blocked } = partitionBulkTargetsByBrandLock(
      ["b", "d"],
      LOCKED,
      "ignore",
    );
    expect(allowed).toEqual(["b", "d"]);
    expect(blocked).toEqual([]);
  });

  it("does not mutate the input array", () => {
    const ids = ["a", "b"];
    partitionBulkTargetsByBrandLock(ids, LOCKED, "ignore");
    expect(ids).toEqual(["a", "b"]);
  });
});
