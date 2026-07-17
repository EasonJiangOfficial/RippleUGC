/**
 * Integration tests for GET/POST/DELETE /api/marketplace/saved — the BRAND
 * creator shortlist endpoint.
 *
 * DISABLED (owner directive 2026-07-17): the shortlist backed the /marketplace
 * directory, which has been taken down; all methods now return 404. The active
 * suite below pins that NEW behavior. The ORIGINAL suite (auth gate, zod body
 * validation, helper status passthrough) is preserved verbatim, commented out,
 * so it can be restored alongside the route handler — the handler signatures
 * changed to zero-arg, so it is line-commented rather than `describe.skip`-ped
 * to keep `tsc --noEmit` green.
 */
import { describe, it, expect } from "vitest";

import { GET, POST, DELETE } from "@/app/api/marketplace/saved/route";

// ─── Disabled-state (NEW behavior) ───────────────────────────────────────────

describe("GET/POST/DELETE /api/marketplace/saved · DISABLED", () => {
  it("GET returns 404", () => {
    expect(GET().status).toBe(404);
  });
  it("POST returns 404", () => {
    expect(POST().status).toBe(404);
  });
  it("DELETE returns 404", () => {
    expect(DELETE().status).toBe(404);
  });
});

// ----------------------------------------------------------------------------
// ORIGINAL SUITE (disabled — restore alongside the route handler) -------------
// ----------------------------------------------------------------------------
// import { describe, it, expect, vi, beforeEach } from "vitest";
// import { NextRequest, NextResponse } from "next/server";
// import type { MarketplaceDirectoryCard } from "@/lib/marketplace/types";
//
// const mockRequireBrandSession = vi.hoisted(() => vi.fn());
// vi.mock("@/lib/brand-auth", () => ({
//   requireBrandSession: () => mockRequireBrandSession(),
// }));
//
// const mockSaved = vi.hoisted(() => ({
//   saveCreator: vi.fn(),
//   unsaveCreator: vi.fn(),
//   listSavedCreators: vi.fn(),
// }));
// vi.mock("@/lib/marketplace/saved", () => mockSaved);
//
// import { GET, POST, DELETE } from "@/app/api/marketplace/saved/route";
//
// const BRAND_OK = { userId: "brand-1", brandId: "brand-1", teamRole: "OWNER", error: null };
//
// function authError(status: 401 | 403) {
//   return {
//     userId: null,
//     brandId: null,
//     teamRole: null,
//     error: NextResponse.json({ error: status === 401 ? "Unauthorized" : "Forbidden" }, { status }),
//   };
// }
//
// function bodyReq(method: "POST" | "DELETE", body: unknown): NextRequest {
//   return new NextRequest("http://localhost/api/marketplace/saved", {
//     method,
//     headers: { "Content-Type": "application/json" },
//     body: typeof body === "string" ? body : JSON.stringify(body),
//   });
// }
//
// const CARD: MarketplaceDirectoryCard = {
//   slug: "katie",
//   displayName: "Katie Creator",
//   headline: null,
//   avatarUrl: null,
//   tags: [],
//   totalViews: 0,
//   followers: 0,
//   videoCount: 0,
//   platforms: [],
// };
//
// beforeEach(() => {
//   vi.clearAllMocks();
//   mockRequireBrandSession.mockResolvedValue(BRAND_OK);
//   mockSaved.saveCreator.mockResolvedValue({ ok: true });
//   mockSaved.unsaveCreator.mockResolvedValue({ ok: true });
//   mockSaved.listSavedCreators.mockResolvedValue([CARD]);
// });
//
// // ─── GET ─────────────────────────────────────────────────────────────────────
//
// describe("GET /api/marketplace/saved", () => {
//   it("returns the brand's shortlist cards", async () => {
//     const res = await GET();
//     expect(res.status).toBe(200);
//     const body = await res.json();
//     expect(body).toEqual({ creators: [CARD] });
//     expect(mockSaved.listSavedCreators).toHaveBeenCalledWith("brand-1");
//   });
//
//   it("401s when not signed in (no shortlist read)", async () => {
//     mockRequireBrandSession.mockResolvedValue(authError(401));
//     const res = await GET();
//     expect(res.status).toBe(401);
//     expect(mockSaved.listSavedCreators).not.toHaveBeenCalled();
//   });
//
//   it("403s when signed in but not a brand", async () => {
//     mockRequireBrandSession.mockResolvedValue(authError(403));
//     const res = await GET();
//     expect(res.status).toBe(403);
//     expect(mockSaved.listSavedCreators).not.toHaveBeenCalled();
//   });
// });
//
// // ─── POST ────────────────────────────────────────────────────────────────────
//
// describe("POST /api/marketplace/saved", () => {
//   it("saves a creator and returns ok", async () => {
//     const res = await POST(bodyReq("POST", { slug: "katie" }));
//     expect(res.status).toBe(200);
//     expect(await res.json()).toEqual({ ok: true });
//     expect(mockSaved.saveCreator).toHaveBeenCalledWith("brand-1", "katie");
//   });
//
//   it("401s when not a brand, without saving", async () => {
//     mockRequireBrandSession.mockResolvedValue(authError(401));
//     const res = await POST(bodyReq("POST", { slug: "katie" }));
//     expect(res.status).toBe(401);
//     expect(mockSaved.saveCreator).not.toHaveBeenCalled();
//   });
//
//   it("400s on a missing slug (zod), without saving", async () => {
//     const res = await POST(bodyReq("POST", {}));
//     expect(res.status).toBe(400);
//     expect(mockSaved.saveCreator).not.toHaveBeenCalled();
//   });
//
//   it("400s on invalid JSON, without saving", async () => {
//     const res = await POST(bodyReq("POST", "{not json"));
//     expect(res.status).toBe(400);
//     expect(mockSaved.saveCreator).not.toHaveBeenCalled();
//   });
//
//   it("passes a helper soft-failure status through (404 unknown slug)", async () => {
//     mockSaved.saveCreator.mockResolvedValue({ ok: false, status: 404, error: "Creator not found." });
//     const res = await POST(bodyReq("POST", { slug: "ghost" }));
//     expect(res.status).toBe(404);
//     expect((await res.json()).error).toBe("Creator not found.");
//   });
//
//   it("passes a 400 self-save soft-failure through", async () => {
//     mockSaved.saveCreator.mockResolvedValue({ ok: false, status: 400, error: "You cannot save yourself." });
//     const res = await POST(bodyReq("POST", { slug: "myself" }));
//     expect(res.status).toBe(400);
//     expect((await res.json()).error).toBe("You cannot save yourself.");
//   });
// });
//
// // ─── DELETE ──────────────────────────────────────────────────────────────────
//
// describe("DELETE /api/marketplace/saved", () => {
//   it("unsaves a creator and returns ok", async () => {
//     const res = await DELETE(bodyReq("DELETE", { slug: "katie" }));
//     expect(res.status).toBe(200);
//     expect(await res.json()).toEqual({ ok: true });
//     expect(mockSaved.unsaveCreator).toHaveBeenCalledWith("brand-1", "katie");
//   });
//
//   it("403s when signed in but not a brand, without unsaving", async () => {
//     mockRequireBrandSession.mockResolvedValue(authError(403));
//     const res = await DELETE(bodyReq("DELETE", { slug: "katie" }));
//     expect(res.status).toBe(403);
//     expect(mockSaved.unsaveCreator).not.toHaveBeenCalled();
//   });
//
//   it("400s on a missing slug, without unsaving", async () => {
//     const res = await DELETE(bodyReq("DELETE", {}));
//     expect(res.status).toBe(400);
//     expect(mockSaved.unsaveCreator).not.toHaveBeenCalled();
//   });
// });
