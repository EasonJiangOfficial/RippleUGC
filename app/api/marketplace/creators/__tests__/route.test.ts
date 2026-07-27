/**
 * Integration tests for GET /api/marketplace/creators.
 *
 * DISABLED (owner directive 2026-07-17): the PUBLIC creator discovery directory
 * (/marketplace) has been taken down and this endpoint now returns 404. The
 * active suite below pins that NEW behavior. The ORIGINAL suite (query parsing,
 * validation, defaults, cache header, body shape) is preserved verbatim,
 * commented out, so it can be restored alongside the route handler — the
 * handler signature changed to zero-arg, so it is line-commented rather than
 * `describe.skip`-ped to keep `tsc --noEmit` green.
 */
import { describe, it, expect } from "vitest";

import { GET } from "@/app/api/marketplace/creators/route";

// ─── Disabled-state (NEW behavior) ───────────────────────────────────────────

describe("GET /api/marketplace/creators · DISABLED", () => {
  it("returns 404 (directory taken down; data no longer queryable)", () => {
    const res = GET();
    expect(res.status).toBe(404);
  });
});

// ----------------------------------------------------------------------------
// ORIGINAL SUITE (disabled — restore alongside the route handler) -------------
// ----------------------------------------------------------------------------
// import { describe, it, expect, vi, beforeEach } from "vitest";
// import { NextRequest } from "next/server";
//
// const mockGetMarketplaceDirectory = vi.hoisted(() => vi.fn());
// vi.mock("@/lib/marketplace/directory", () => ({
//   getMarketplaceDirectory: (...args: unknown[]) =>
//     mockGetMarketplaceDirectory(...args),
// }));
//
// import { GET } from "@/app/api/marketplace/creators/route";
//
// /** Stand-in directory result the mocked builder returns. */
// const DIRECTORY_RESULT = {
//   creators: [
//     {
//       slug: "katie",
//       displayName: "Katie Creator",
//       headline: "Top 1% UGC",
//       avatarUrl: null,
//       tags: ["beauty"],
//       totalViews: 1000,
//       followers: 500,
//       videoCount: 12,
//       platforms: ["INSTAGRAM"],
//     },
//   ],
//   total: 1,
//   page: 1,
//   limit: 24,
// };
//
// function req(qs = ""): NextRequest {
//   return new NextRequest(`http://localhost/api/marketplace/creators${qs}`);
// }
//
// /** The single params object the route forwarded to getMarketplaceDirectory. */
// function forwardedParams() {
//   return mockGetMarketplaceDirectory.mock.calls[0][0];
// }
//
// beforeEach(() => {
//   vi.clearAllMocks();
//   mockGetMarketplaceDirectory.mockResolvedValue(DIRECTORY_RESULT);
// });
//
// // ─── Defaults + response shape ───────────────────────────────────────────────
//
// describe("GET /api/marketplace/creators · defaults + response", () => {
//   it("returns 200 with the directory result body shape", async () => {
//     const res = await GET(req());
//     const body = await res.json();
//     expect(res.status).toBe(200);
//     expect(body).toEqual(DIRECTORY_RESULT);
//     expect(body).toHaveProperty("creators");
//     expect(body).toHaveProperty("total");
//     expect(body).toHaveProperty("page");
//     expect(body).toHaveProperty("limit");
//   });
//
//   it("forwards undefined params when none are supplied (defaults downstream)", async () => {
//     await GET(req());
//     const params = forwardedParams();
//     expect(params.q).toBeUndefined();
//     // tags transforms to [] (no input → empty array, not undefined).
//     expect(params.tags).toEqual([]);
//     expect(params.platform).toBeUndefined();
//     expect(params.sort).toBeUndefined();
//     expect(params.page).toBeUndefined();
//     expect(params.limit).toBeUndefined();
//   });
//
//   it("sets the public edge-cache header (s-maxage + stale-while-revalidate)", async () => {
//     const res = await GET(req());
//     const cacheControl = res.headers.get("Cache-Control");
//     expect(cacheControl).toBe(
//       "public, s-maxage=120, stale-while-revalidate=600",
//     );
//   });
// });
//
// // ─── Query parsing ───────────────────────────────────────────────────────────
//
// describe("GET /api/marketplace/creators · query parsing", () => {
//   it("forwards a trimmed q", async () => {
//     await GET(req("?q=beauty"));
//     expect(forwardedParams().q).toBe("beauty");
//   });
//
//   it("comma-splits tags, lowercases + trims them, and drops blanks", async () => {
//     await GET(req("?tags=Beauty,%20FITNESS%20,,skincare"));
//     expect(forwardedParams().tags).toEqual(["beauty", "fitness", "skincare"]);
//   });
//
//   it("caps tags at 10", async () => {
//     const many = Array.from({ length: 15 }, (_, i) => `t${i}`).join(",");
//     await GET(req(`?tags=${many}`));
//     expect(forwardedParams().tags).toHaveLength(10);
//   });
//
//   it("forwards a valid platform enum", async () => {
//     await GET(req("?platform=TIKTOK"));
//     expect(forwardedParams().platform).toBe("TIKTOK");
//   });
//
//   it("forwards a valid sort enum", async () => {
//     await GET(req("?sort=views"));
//     expect(forwardedParams().sort).toBe("views");
//   });
//
//   it("coerces page + limit to numbers", async () => {
//     await GET(req("?page=3&limit=50"));
//     const params = forwardedParams();
//     expect(params.page).toBe(3);
//     expect(params.limit).toBe(50);
//   });
//
//   it("forwards a full combined query", async () => {
//     await GET(
//       req("?q=glow&tags=Beauty,Skincare&platform=INSTAGRAM&sort=followers&page=2&limit=12"),
//     );
//     expect(forwardedParams()).toEqual({
//       q: "glow",
//       tags: ["beauty", "skincare"],
//       platform: "INSTAGRAM",
//       sort: "followers",
//       page: 2,
//       limit: 12,
//     });
//   });
// });
//
// // ─── Validation gate (400, no DB read) ───────────────────────────────────────
//
// describe("GET /api/marketplace/creators · validation", () => {
//   it("rejects an invalid platform enum with 400 (no directory read)", async () => {
//     const res = await GET(req("?platform=PINTEREST"));
//     expect(res.status).toBe(400);
//     const body = await res.json();
//     expect(body.error).toBeDefined();
//     expect(mockGetMarketplaceDirectory).not.toHaveBeenCalled();
//   });
//
//   it("rejects an invalid sort enum with 400 (no directory read)", async () => {
//     const res = await GET(req("?sort=trending"));
//     expect(res.status).toBe(400);
//     expect(mockGetMarketplaceDirectory).not.toHaveBeenCalled();
//   });
//
//   it("rejects a page below 1 with 400", async () => {
//     const res = await GET(req("?page=0"));
//     expect(res.status).toBe(400);
//     expect(mockGetMarketplaceDirectory).not.toHaveBeenCalled();
//   });
//
//   it("rejects a limit over the 60 cap with 400", async () => {
//     const res = await GET(req("?limit=61"));
//     expect(res.status).toBe(400);
//     expect(mockGetMarketplaceDirectory).not.toHaveBeenCalled();
//   });
//
//   it("rejects a non-numeric page with 400", async () => {
//     const res = await GET(req("?page=abc"));
//     expect(res.status).toBe(400);
//     expect(mockGetMarketplaceDirectory).not.toHaveBeenCalled();
//   });
// });
