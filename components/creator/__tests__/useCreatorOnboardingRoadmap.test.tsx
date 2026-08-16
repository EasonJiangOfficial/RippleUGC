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
});

  it("uses a server-provided roadmap and skips the mount fetch entirely", async () => {
    const initial = {
      done: 6,
      total: 6,
      pct: 100,
      focusMode: false,
      steps: [],
    } as unknown as Parameters<typeof useCreatorOnboardingRoadmap>[0];

    const { result } = renderHook(() => useCreatorOnboardingRoadmap(initial));

    expect(result.current.loading).toBe(false);
    expect(result.current.roadmap?.pct).toBe(100);
    await waitFor(() => expect(fetch).not.toHaveBeenCalled());
  });

