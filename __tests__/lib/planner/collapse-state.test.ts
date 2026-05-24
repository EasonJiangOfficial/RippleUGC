/**
 * Tests for lib/planner/collapse-state.ts — verifies defaults, deviation
 * semantics, toggle behavior, and localStorage round-trip.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  statusKey,
  brandKey,
  readDeviationSet,
  writeDeviationSet,
  isStatusExpanded,
  isBrandExpanded,
  toggleStatusKey,
  toggleBrandKey,
  toggleKey,
  statusDefaultExpanded,
  brandDefaultExpanded,
} from "@/lib/planner/collapse-state";

// ─── Mock localStorage on globalThis (node test env) ────────────────────────

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.has(k) ? (this.map.get(k) as string) : null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
  clear(): void {
    this.map.clear();
  }
  get length(): number {
    return this.map.size;
  }
  key(i: number): string | null {
    return [...this.map.keys()][i] ?? null;
  }
}

let storage: MemoryStorage;

beforeEach(() => {
  storage = new MemoryStorage();
  // Install both `window` and `window.localStorage` for the modules to find.
  vi.stubGlobal("window", { localStorage: storage });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ─── Key builders ───────────────────────────────────────────────────────────

describe("key builders", () => {
  it("statusKey()", () => {
    expect(statusKey("SCHEDULED")).toBe("status:SCHEDULED");
    expect(statusKey("PUBLISHED")).toBe("status:PUBLISHED");
  });
  it("brandKey()", () => {
    expect(brandKey("SCHEDULED", "brand-1")).toBe("brand:SCHEDULED:brand-1");
    expect(brandKey("PUBLISHED", "cmp-XYZ")).toBe("brand:PUBLISHED:cmp-XYZ");
  });
});

// ─── Defaults ──────────────────────────────────────────────────────────────

describe("defaults", () => {
  it("active statuses default to expanded", () => {
    expect(statusDefaultExpanded("SCHEDULED")).toBe(true);
    expect(statusDefaultExpanded("PUBLISHING")).toBe(true);
    expect(statusDefaultExpanded("PENDING_APPROVAL")).toBe(true);
  });
  it("terminal statuses default to collapsed", () => {
    expect(statusDefaultExpanded("PUBLISHED")).toBe(false);
    expect(statusDefaultExpanded("FAILED")).toBe(false);
    expect(statusDefaultExpanded("CANCELLED")).toBe(false);
    expect(statusDefaultExpanded("REJECTED")).toBe(false);
    expect(statusDefaultExpanded("PARTIALLY_PUBLISHED")).toBe(false);
  });
  it("brand groups always default to expanded", () => {
    expect(brandDefaultExpanded()).toBe(true);
  });
});

// ─── isStatusExpanded ───────────────────────────────────────────────────────

describe("isStatusExpanded — active statuses (default expanded)", () => {
  it("returns TRUE when no deviation is recorded", () => {
    expect(isStatusExpanded("SCHEDULED", new Set())).toBe(true);
  });
  it("returns FALSE when the user explicitly collapsed it", () => {
    expect(isStatusExpanded("SCHEDULED", new Set(["status:SCHEDULED"]))).toBe(false);
  });
});

describe("isStatusExpanded — terminal statuses (default collapsed)", () => {
  it("returns FALSE when no deviation is recorded", () => {
    expect(isStatusExpanded("PUBLISHED", new Set())).toBe(false);
    expect(isStatusExpanded("FAILED", new Set())).toBe(false);
  });
  it("returns TRUE when the user explicitly expanded it", () => {
    expect(isStatusExpanded("PUBLISHED", new Set(["status:PUBLISHED"]))).toBe(true);
  });
});

// ─── isBrandExpanded ────────────────────────────────────────────────────────

describe("isBrandExpanded", () => {
  it("returns TRUE by default", () => {
    expect(isBrandExpanded("SCHEDULED", "brand-1", new Set())).toBe(true);
  });
  it("returns FALSE when user collapsed the brand group", () => {
    expect(
      isBrandExpanded("SCHEDULED", "brand-1", new Set(["brand:SCHEDULED:brand-1"])),
    ).toBe(false);
  });
});

// ─── toggleKey / toggleStatusKey / toggleBrandKey ──────────────────────────

describe("toggleKey", () => {
  it("adds key when missing, returns NEW set", () => {
    const initial = new Set<string>();
    const next = toggleKey(initial, "foo");
    expect(next.has("foo")).toBe(true);
    // Immutability: original untouched.
    expect(initial.size).toBe(0);
    // Identity: new Set, not same reference.
    expect(next).not.toBe(initial);
  });
  it("removes key when present", () => {
    const initial = new Set<string>(["foo"]);
    const next = toggleKey(initial, "foo");
    expect(next.has("foo")).toBe(false);
  });
});

describe("toggleStatusKey + toggleBrandKey", () => {
  it("collapsing an active status records a deviation", () => {
    const next = toggleStatusKey("SCHEDULED", new Set());
    expect(isStatusExpanded("SCHEDULED", next)).toBe(false);
  });
  it("expanding a terminal status records a deviation", () => {
    const next = toggleStatusKey("PUBLISHED", new Set());
    expect(isStatusExpanded("PUBLISHED", next)).toBe(true);
  });
  it("toggling a brand flips its expansion state", () => {
    const open = new Set<string>();
    const closed = toggleBrandKey("SCHEDULED", "brand-1", open);
    const reopened = toggleBrandKey("SCHEDULED", "brand-1", closed);
    expect(isBrandExpanded("SCHEDULED", "brand-1", open)).toBe(true);
    expect(isBrandExpanded("SCHEDULED", "brand-1", closed)).toBe(false);
    expect(isBrandExpanded("SCHEDULED", "brand-1", reopened)).toBe(true);
  });
});

// ─── Persistence round-trip ─────────────────────────────────────────────────

describe("localStorage round-trip", () => {
  it("read returns empty Set when nothing is stored", () => {
    expect(readDeviationSet().size).toBe(0);
  });

  it("write + read preserves the Set contents", () => {
    const original = new Set(["status:SCHEDULED", "brand:PUBLISHED:b-1"]);
    writeDeviationSet(original);
    const round = readDeviationSet();
    expect(round.has("status:SCHEDULED")).toBe(true);
    expect(round.has("brand:PUBLISHED:b-1")).toBe(true);
    expect(round.size).toBe(2);
  });

  it("read returns empty Set on corrupted JSON", () => {
    storage.setItem("planner-table-deviations-v1", "{not valid json");
    expect(readDeviationSet().size).toBe(0);
  });

  it("read returns empty Set when stored value is not an array", () => {
    storage.setItem(
      "planner-table-deviations-v1",
      JSON.stringify({ this: "is not an array" }),
    );
    expect(readDeviationSet().size).toBe(0);
  });

  it("read filters out non-string entries", () => {
    storage.setItem(
      "planner-table-deviations-v1",
      JSON.stringify(["status:SCHEDULED", 42, null, "brand:PUBLISHED:x"]),
    );
    const round = readDeviationSet();
    expect(round.size).toBe(2);
    expect(round.has("status:SCHEDULED")).toBe(true);
    expect(round.has("brand:PUBLISHED:x")).toBe(true);
  });

  it("write swallows quota errors silently", () => {
    // Replace localStorage with one that throws on setItem.
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("QuotaExceeded");
        },
        removeItem: () => {},
      },
    });
    // Should not throw.
    expect(() => writeDeviationSet(new Set(["foo"]))).not.toThrow();
  });
});

// ─── SSR safety ────────────────────────────────────────────────────────────

describe("SSR safety (no window)", () => {
  it("readDeviationSet returns empty Set when window is undefined", () => {
    vi.stubGlobal("window", undefined);
    expect(readDeviationSet().size).toBe(0);
  });
  it("writeDeviationSet is a no-op when window is undefined", () => {
    vi.stubGlobal("window", undefined);
    expect(() => writeDeviationSet(new Set(["foo"]))).not.toThrow();
  });
});
