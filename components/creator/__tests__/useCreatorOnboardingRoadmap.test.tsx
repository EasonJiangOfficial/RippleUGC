// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useCreatorOnboardingRoadmap } from "../useCreatorOnboardingRoadmap";

describe("useCreatorOnboardingRoadmap", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ done: 1, total: 5, pct: 20, focusMode: true, steps: [] }),
      })) as unknown as typeof fetch,
    );
  });

  it("loads roadmap from API", async () => {
    const { result } = renderHook(() => useCreatorOnboardingRoadmap());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.roadmap?.done).toBe(1);
    expect(fetch).toHaveBeenCalledWith("/api/creator/onboarding-roadmap");
  });

  /**
   * app/roadmap/page.tsx resolves the roadmap SERVER-side (the same
   * `getCreatorOnboardingRoadmap` the API route calls) and hands it down, so
   * the page paints on first render instead of flashing an empty card — which
   * on THAT page would look exactly like the disappearing-roadmap bug it was
   * built to fix.
   *
   * The no-fetch half is not tidiness: that endpoint runs ~10 counts plus a
   * Discord membership check, and firing it again for an answer already in
   * props would double it on every visit.
   */
  it("uses a server-provided roadmap and skips the mount fetch entirely", async () => {
    const initial = {
      done: 6,
      total: 6,
      pct: 100,
      focusMode: false,
      steps: [],
    } as unknown as Parameters<typeof useCreatorOnboardingRoadmap>[0];

    const { result } = renderHook(() => useCreatorOnboardingRoadmap(initial));

    // Resolved at mount — never "loading", so no empty frame to paint.
    expect(result.current.loading).toBe(false);
    expect(result.current.roadmap?.pct).toBe(100);
    await waitFor(() => expect(fetch).not.toHaveBeenCalled());
  });
});
