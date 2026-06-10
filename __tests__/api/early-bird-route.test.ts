/**
 * Tests for GET /api/public/early-bird — the public "first 100 users"
 * countdown behind the early-bird pricing callout.
 *
 * Covers:
 *   - The count's where clause: ONLY real creator signups — role CREATOR
 *     (excludes BRAND-role accounts, i.e. brands AND communities),
 *     isCoachingAccount false (excludes auto-provisioned team accounts),
 *     adminRole USER (excludes ADMIN / REVIEWER staff).
 *   - remaining / taken math, including the over-100 clamp (taken is capped
 *     at total so the public payload never leaks the exact user count).
 *   - CDN Cache-Control on success; no-store + 503 on DB failure.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const userCountMock = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: { user: { count: (...args: unknown[]) => userCountMock(...args) } },
}));

// unstable_cache needs a Next.js incremental-cache runtime; in tests it
// degrades to a passthrough so the route exercises the real count function.
vi.mock("next/cache", () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}));

import { GET } from "@/app/api/public/early-bird/route";

beforeEach(() => {
  vi.clearAllMocks();
  userCountMock.mockResolvedValue(37);
});

describe("GET /api/public/early-bird", () => {
  it("counts only real creator signups — CREATOR role, not coaching, not staff", async () => {
    await GET();

    expect(userCountMock).toHaveBeenCalledTimes(1);
    expect(userCountMock).toHaveBeenCalledWith({
      where: {
        role: "CREATOR",
        isCoachingAccount: false,
        adminRole: "USER",
      },
    });
  });

  it("returns { total: 100, taken, remaining } from the signup count", async () => {
    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ total: 100, taken: 37, remaining: 63 });
  });

  it("reports zero remaining when exactly 100 signups exist", async () => {
    userCountMock.mockResolvedValue(100);

    const res = await GET();

    expect(await res.json()).toEqual({ total: 100, taken: 100, remaining: 0 });
  });

  it("clamps taken at 100 and remaining at 0 once the cohort is over-full", async () => {
    userCountMock.mockResolvedValue(412);

    const res = await GET();

    // taken must NOT reveal the exact user count past the cohort size.
    expect(await res.json()).toEqual({ total: 100, taken: 100, remaining: 0 });
  });

  it("sets a CDN-cacheable Cache-Control header on success", async () => {
    const res = await GET();

    expect(res.headers.get("Cache-Control")).toBe(
      "public, s-maxage=300, stale-while-revalidate=600",
    );
  });

  it("returns 503 with no-store when the count fails", async () => {
    userCountMock.mockRejectedValue(new Error("db down"));
    const consoleSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    const res = await GET();

    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body.error).toBeTruthy();
    // The error payload must not leak internals.
    expect(JSON.stringify(body)).not.toContain("db down");
    consoleSpy.mockRestore();
  });
});
