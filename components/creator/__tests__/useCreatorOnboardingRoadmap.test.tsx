// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useCreatorOnboardingRoadmap } from "../useCreatorOnboardingRoadmap";
const useSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({ useSession: () => useSession() }));

describe("useCreatorOnboardingRoadmap", () => {
  beforeEach(() => {
    useSession.mockReturnValue({ data: { user: { role: "CREATOR", teamMemberships: [] } } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ done: 1, total: 5, pct: 20, focusMode: true, steps: [] }),
      })) as unknown as typeof fetch,
    );
  });

  it.each(["EDITOR", "HEAD_EDITOR"])("does not fetch or show creator onboarding for %s", role => {
    useSession.mockReturnValue({ data: { user: { role: "CREATOR", isCreatorEnabled: true, teamMemberships: [{ role }] } } });
    const { result } = renderHook(() => useCreatorOnboardingRoadmap());
    expect(result.current.roadmap).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("discards a late roadmap response after the session becomes an editor", async () => {
    let resolveFetch!: (value: unknown) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise(resolve => { resolveFetch = resolve; })));
    const { result, rerender } = renderHook(() => useCreatorOnboardingRoadmap());
    useSession.mockReturnValue({ data: { user: { role: "CREATOR", teamMemberships: [{ role: "EDITOR" }] } } });
    rerender();
    resolveFetch({ ok: true, json: async () => ({ done: 1, steps: [] }) });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.roadmap).toBeNull();
  });

  it("distinguishes a fresh-seat denial from a generic loading failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503 })));
    const first = renderHook(() => useCreatorOnboardingRoadmap());
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    expect(first.result.current.denied).toBe(false);
    first.unmount();

    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 403 })));
    const second = renderHook(() => useCreatorOnboardingRoadmap());
    await waitFor(() => expect(second.result.current.loading).toBe(false));
    expect(second.result.current.denied).toBe(true);
  });

  it("loads roadmap from API", async () => {
    const { result } = renderHook(() => useCreatorOnboardingRoadmap());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.roadmap?.done).toBe(1);
    expect(fetch).toHaveBeenCalledWith("/api/creator/onboarding-roadmap");
  });

  it("uses a server-provided roadmap and skips the mount fetch entirely", () => {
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
    expect(fetch).not.toHaveBeenCalled();
  });
});
