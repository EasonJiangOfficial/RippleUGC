// @vitest-environment jsdom
/**
 * Unit tests for lib/community/use-impersonation.ts — useImpersonationStatus.
 *
 * The client-safe hook the Sidebar/AppLayout use to learn whether a read-only
 * "View as" session is live (the rc_impersonate cookie is httpOnly, so client
 * JS asks the server). Two behaviours are load-bearing for the "View as" fix:
 *
 *  1. It must surface the impersonated creator's `image` (the status route
 *     returns it; the hook previously dropped it, leaving the Sidebar profile
 *     stuck on the leader's avatar).
 *  2. It must RE-FETCH on client navigation. "View as" is entered via a soft
 *     router.push("/dashboard") AFTER the POST sets the cookie, but the root
 *     AppLayout (and Sidebar) stay mounted across that navigation — a mount-only
 *     fetch reads the pre-cookie state and never refreshes, so the leader's nav +
 *     profile stay stuck. Keying the effect on the pathname fixes this.
 *
 * `next/navigation` usePathname and global fetch are mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const mockUsePathname = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ usePathname: () => mockUsePathname() }));

import { useImpersonationStatus } from "@/lib/community/use-impersonation";

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    json: async () => body,
  } as unknown as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUsePathname.mockReturnValue("/community/creators");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useImpersonationStatus", () => {
  it("returns the impersonated creator's name AND image when impersonating", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          impersonating: true,
          creatorId: "creator-1",
          name: "Jomar",
          image: "https://cdn.test/jomar.png",
        }),
      ),
    );

    const { result } = renderHook(() => useImpersonationStatus());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.impersonating).toBe(true);
    expect(result.current.creatorId).toBe("creator-1");
    expect(result.current.name).toBe("Jomar");
    // The image field is the regression this test guards — it must not be dropped.
    expect(result.current.image).toBe("https://cdn.test/jomar.png");
  });

  it("re-fetches on pathname change so the cookie set during a soft nav is seen", async () => {
    // First fetch (mount at /community/creators) — cookie not set yet.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          impersonating: false,
          creatorId: null,
          name: null,
          image: null,
        }),
      )
      // Second fetch (after router.push("/dashboard") sets the cookie).
      .mockResolvedValueOnce(
        jsonResponse({
          impersonating: true,
          creatorId: "creator-1",
          name: "Jomar",
          image: "https://cdn.test/jomar.png",
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { result, rerender } = renderHook(() => useImpersonationStatus());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.impersonating).toBe(false);

    // Simulate the soft navigation: pathname flips, layout stays mounted.
    mockUsePathname.mockReturnValue("/dashboard");
    rerender();

    await waitFor(() => expect(result.current.impersonating).toBe(true));
    expect(result.current.name).toBe("Jomar");
    expect(result.current.image).toBe("https://cdn.test/jomar.png");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails open to 'not impersonating' on a non-ok response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false }) as unknown as Response),
    );

    const { result } = renderHook(() => useImpersonationStatus());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.impersonating).toBe(false);
    expect(result.current.image).toBeNull();
  });
});
