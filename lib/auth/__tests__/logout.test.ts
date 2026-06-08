/**
 * Unit tests for `fullLogout()` — the client-side full-logout helper that
 * closes the logout security gap where NextAuth `signOut()` cleared its own
 * session-token cookie but left the custom `rc_impersonate` cookie behind.
 *
 * The two behaviours that matter for the fix:
 *   1. The impersonation cookie is cleared (POST /api/auth/clear-impersonation)
 *      BEFORE `signOut()` runs — so the cookie is reliably gone before the
 *      sign-out navigation can abort in-flight requests.
 *   2. `signOut()` is always called with `callbackUrl: "/"` (or the override) so
 *      the session-token cookie is cleared and the user lands on the landing page.
 *
 * `next-auth/react` and global `fetch` are mocked so we observe call order and
 * arguments without a browser.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSignOut = vi.hoisted(() =>
  vi.fn(async (_options?: unknown): Promise<void> => undefined),
);

vi.mock("next-auth/react", () => ({
  signOut: (options?: unknown) => mockSignOut(options),
}));

import {
  fullLogout,
  CLEAR_IMPERSONATION_PATH,
} from "@/lib/auth/logout";

/** Records the literal order of side effects so we can assert "clear → signOut". */
let callOrder: string[];
let mockFetch: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  callOrder = [];

  mockFetch = vi.fn(async () => {
    callOrder.push("fetch");
    return { ok: true } as Response;
  });
  vi.stubGlobal("fetch", mockFetch);

  mockSignOut.mockImplementation(async () => {
    callOrder.push("signOut");
    return undefined;
  });
});

describe("fullLogout · ordering (the fix)", () => {
  it("clears the impersonation cookie BEFORE calling signOut", async () => {
    await fullLogout();
    expect(callOrder).toEqual(["fetch", "signOut"]);
  });

  it("POSTs to the clear-impersonation endpoint", async () => {
    await fullLogout();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(CLEAR_IMPERSONATION_PATH);
    expect(url).toBe("/api/auth/clear-impersonation");
    expect(init).toMatchObject({ method: "POST" });
  });

  it("sends same-origin credentials so the httpOnly cookie rides along", async () => {
    await fullLogout();
    const [, init] = mockFetch.mock.calls[0];
    expect(init).toMatchObject({ credentials: "same-origin" });
  });

  it("awaits the clear request before signing out (fetch resolves first)", async () => {
    // A deferred fetch: signOut must not be observed until fetch settles.
    let resolveFetch!: () => void;
    mockFetch.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = () => {
            callOrder.push("fetch");
            resolve({ ok: true } as Response);
          };
        }),
    );

    const p = fullLogout();
    // Give the microtask queue a tick — signOut should NOT have run yet.
    await Promise.resolve();
    expect(callOrder).not.toContain("signOut");

    resolveFetch();
    await p;
    expect(callOrder).toEqual(["fetch", "signOut"]);
  });
});

describe("fullLogout · signOut arguments", () => {
  it("calls signOut with callbackUrl '/' by default (normal user logout)", async () => {
    await fullLogout();
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockSignOut).toHaveBeenCalledWith({ callbackUrl: "/" });
  });

  it("forwards an explicit callbackUrl override", async () => {
    await fullLogout({ callbackUrl: "/login" });
    expect(mockSignOut).toHaveBeenCalledWith({ callbackUrl: "/login" });
  });
});

describe("fullLogout · leader-impersonating logout", () => {
  it("still clears rc_impersonate then signs out (the leader-with-cookie case)", async () => {
    // The server endpoint owns deleting rc_impersonate; from the client's
    // perspective the only observable contract is: POST the clear endpoint,
    // then sign out. Both happen, in order.
    await fullLogout();
    expect(mockFetch).toHaveBeenCalledWith(
      CLEAR_IMPERSONATION_PATH,
      expect.objectContaining({ method: "POST" }),
    );
    expect(mockSignOut).toHaveBeenCalledWith({ callbackUrl: "/" });
    expect(callOrder).toEqual(["fetch", "signOut"]);
  });
});

describe("fullLogout · resilience (must never block logout)", () => {
  it("still calls signOut when the clear request rejects (network error)", async () => {
    mockFetch.mockRejectedValue(new Error("network down"));
    await expect(fullLogout()).resolves.toBeUndefined();
    expect(mockSignOut).toHaveBeenCalledWith({ callbackUrl: "/" });
  });

  it("still calls signOut when the clear endpoint returns non-OK", async () => {
    // A 500 from the clear endpoint must not abort logout — signOut is what
    // actually revokes the session.
    mockFetch.mockImplementation(async () => {
      callOrder.push("fetch");
      return { ok: false, status: 500 } as Response;
    });
    await fullLogout();
    expect(callOrder).toEqual(["fetch", "signOut"]);
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });

  it("does not throw if fetch itself is unavailable", async () => {
    mockFetch.mockImplementation(() => {
      throw new Error("fetch threw synchronously");
    });
    await expect(fullLogout()).resolves.toBeUndefined();
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });
});
