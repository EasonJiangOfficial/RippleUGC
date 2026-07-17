// @vitest-environment jsdom
/**
 * useSidebarCollapse — the persisted desktop icon-rail collapse state shared by
 * the creator AppLayout and the org-staff WorkspaceShell.
 *
 * Contract:
 *   - defaults to EXPANDED (collapsed:false) when nothing is stored;
 *   - reads a persisted "1" on mount → collapsed:true (no flash — the read is
 *     an effect, but jsdom flushes it before the first assertion);
 *   - toggle() flips the flag AND writes "1"/"0" to the given storage key;
 *   - the choice PERSISTS ACROSS REMOUNT (a fresh hook instance with the same
 *     key reads the stored value);
 *   - distinct keys are independent;
 *   - a throwing localStorage never crashes the hook (fails to the default).
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useSidebarCollapse } from "@/components/layout/useSidebarCollapse";

const KEY = "ripple:sidebar-collapsed";
const WS_KEY = "ripple:workspace-sidebar-collapsed";

beforeEach(() => {
  window.localStorage.clear();
});

describe("useSidebarCollapse", () => {
  it("defaults to expanded when nothing is stored", () => {
    const { result } = renderHook(() => useSidebarCollapse(KEY));
    expect(result.current.collapsed).toBe(false);
    // Mount effect writes the current (expanded) value.
    expect(window.localStorage.getItem(KEY)).toBe("0");
  });

  it("reads a persisted '1' on mount → collapsed", () => {
    window.localStorage.setItem(KEY, "1");
    const { result } = renderHook(() => useSidebarCollapse(KEY));
    expect(result.current.collapsed).toBe(true);
  });

  it("toggle() flips the flag and persists it to the storage key", () => {
    const { result } = renderHook(() => useSidebarCollapse(KEY));
    expect(result.current.collapsed).toBe(false);

    act(() => result.current.toggle());
    expect(result.current.collapsed).toBe(true);
    expect(window.localStorage.getItem(KEY)).toBe("1");

    act(() => result.current.toggle());
    expect(result.current.collapsed).toBe(false);
    expect(window.localStorage.getItem(KEY)).toBe("0");
  });

  it("PERSISTS the collapsed choice across a remount (new instance reads storage)", () => {
    const first = renderHook(() => useSidebarCollapse(KEY));
    act(() => first.result.current.toggle()); // → collapsed, writes "1"
    expect(window.localStorage.getItem(KEY)).toBe("1");
    first.unmount();

    // Fresh mount — simulates a page reload / remount.
    const second = renderHook(() => useSidebarCollapse(KEY));
    expect(second.result.current.collapsed).toBe(true);
  });

  it("keeps the creator and workspace rails independent (distinct keys)", () => {
    const creator = renderHook(() => useSidebarCollapse(KEY));
    const workspace = renderHook(() => useSidebarCollapse(WS_KEY));

    act(() => creator.result.current.toggle()); // only creator collapses

    expect(creator.result.current.collapsed).toBe(true);
    expect(workspace.result.current.collapsed).toBe(false);
    expect(window.localStorage.getItem(KEY)).toBe("1");
    expect(window.localStorage.getItem(WS_KEY)).toBe("0");
  });

  it("survives a throwing localStorage (falls to the expanded default, no crash)", () => {
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("blocked (private mode)");
      });
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("blocked (private mode)");
      });

    const { result } = renderHook(() => useSidebarCollapse(KEY));
    expect(result.current.collapsed).toBe(false);
    // toggle must not throw even though setItem throws.
    expect(() => act(() => result.current.toggle())).not.toThrow();
    expect(result.current.collapsed).toBe(true);

    getItem.mockRestore();
    setItem.mockRestore();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
