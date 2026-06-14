// @vitest-environment jsdom
/**
 * Tests for usePortfolioDraft — specifically the EDIT-mode seeding contract
 * added for the portfolio edit flow:
 *
 *  - create mode (default) reads + writes the localStorage draft (unchanged);
 *  - edit mode (seed + persist:false) seeds from the saved brief, is `loaded`
 *    immediately, and NEVER reads or writes the create-draft key — so a stale
 *    half-finished create can't leak into an edit, and edits don't clobber it.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  usePortfolioDraft,
  EMPTY_DRAFT,
} from "@/components/portfolio/usePortfolioDraft";

const DRAFT_KEY = "rippleugc:portfolio-draft:v2";

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("usePortfolioDraft — create mode (default)", () => {
  it("hydrates from the localStorage draft and persists updates", () => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ displayName: "Saved Jane" }));
    const { result } = renderHook(() => usePortfolioDraft());
    expect(result.current.loaded).toBe(true);
    expect(result.current.draft.displayName).toBe("Saved Jane");

    act(() => result.current.update({ tagline: "new tagline" }));
    const persisted = JSON.parse(localStorage.getItem(DRAFT_KEY)!);
    expect(persisted.tagline).toBe("new tagline");
  });
});

describe("usePortfolioDraft — edit mode (seed, persist:false)", () => {
  const seed = { displayName: "Brief Jane", niches: ["beauty"] };

  it("seeds from the brief merged over EMPTY_DRAFT and is loaded immediately", () => {
    const { result } = renderHook(() =>
      usePortfolioDraft({ seed, persist: false }),
    );
    expect(result.current.loaded).toBe(true);
    expect(result.current.draft.displayName).toBe("Brief Jane");
    expect(result.current.draft.niches).toEqual(["beauty"]);
    // Missing fields still come from EMPTY_DRAFT.
    expect(result.current.draft.brands).toEqual(EMPTY_DRAFT.brands);
  });

  it("IGNORES a pre-existing create-draft in localStorage", () => {
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ displayName: "Stale Create Draft" }),
    );
    const { result } = renderHook(() =>
      usePortfolioDraft({ seed, persist: false }),
    );
    // The brief seed wins — the stale create-draft never leaks in.
    expect(result.current.draft.displayName).toBe("Brief Jane");
  });

  it("does NOT write to localStorage on update", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { result } = renderHook(() =>
      usePortfolioDraft({ seed, persist: false }),
    );
    act(() => result.current.update({ tagline: "edited" }));
    expect(result.current.draft.tagline).toBe("edited");
    expect(setItem).not.toHaveBeenCalled();
  });

  it("clear() resets to the seed and never removes the create-draft key", () => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ displayName: "Create" }));
    const removeItem = vi.spyOn(Storage.prototype, "removeItem");
    const { result } = renderHook(() =>
      usePortfolioDraft({ seed, persist: false }),
    );
    act(() => result.current.update({ tagline: "edited" }));
    act(() => result.current.clear());
    expect(result.current.draft.displayName).toBe("Brief Jane");
    // tagline resets to the EMPTY_DRAFT default ("") — the "edited" value is gone.
    expect(result.current.draft.tagline).toBe("");
    expect(removeItem).not.toHaveBeenCalled();
    // The create-draft is untouched.
    expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull();
  });
});
