/**
 * Regression coverage for course-module rename (owner report 2026-07-17: "I
 * should be able to rename the modules but now I'm not able to").
 *
 * Root cause (see app/community/course/page.tsx ModuleBlock): the UI never
 * shipped a rename affordance for modules — only lessons got inline editing
 * in #464. This PATCH route itself was already correct; these tests pin its
 * contract (rename works when owned; auth + validation reject a bad request)
 * so a future regression on the API side is caught even though the fix this
 * round is UI-only.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { requireLeaderMock, findOwnedModuleMock, prismaMock } = vi.hoisted(
  () => ({
    requireLeaderMock: vi.fn(),
    findOwnedModuleMock: vi.fn(),
    prismaMock: { courseModule: { update: vi.fn(), delete: vi.fn() } },
  }),
);

vi.mock("@/lib/org/nav-feature-guard", () => ({
  // Wiring only: this suite is not about the Team-members visibility toggles,
  // and the real guard reads prisma. The gate itself is covered by
  // lib/org/__tests__/nav-feature-guard.test.ts.
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
  isNavFeatureVisible: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/community/auth", () => ({ requireOrgLeader: requireLeaderMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/community/courses", () => ({
  findOwnedModule: findOwnedModuleMock,
}));

import { PATCH as patchModule } from "@/app/api/community/courses/modules/[id]/route";

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/x", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireLeaderMock.mockResolvedValue({ orgId: "comm-1", error: null });
  findOwnedModuleMock.mockResolvedValue({ id: "mod-1", course: { kind: "COURSE" } });
});

describe("PATCH /api/community/courses/modules/[id] — rename", () => {
  it("renames the module when owned by the acting org (200, PATCHes the new title)", async () => {
    prismaMock.courseModule.update.mockResolvedValue({
      id: "mod-1",
      title: "Getting Started",
    });
    const res = await patchModule(patchReq({ title: "Getting Started" }), {
      params: Promise.resolve({ id: "mod-1" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.module.title).toBe("Getting Started");
    expect(prismaMock.courseModule.update).toHaveBeenCalledWith({
      where: { id: "mod-1" },
      data: { title: "Getting Started" },
    });
  });

  it("404s (never calls update) when the module isn't owned by this org — cross-org rename is blocked", async () => {
    findOwnedModuleMock.mockResolvedValue(null);
    const res = await patchModule(patchReq({ title: "Hijacked" }), {
      params: Promise.resolve({ id: "other-orgs-module" }),
    });
    expect(res.status).toBe(404);
    expect(prismaMock.courseModule.update).not.toHaveBeenCalled();
  });

  it("rejects a non-leader/unauthorized caller before touching ownership or the DB", async () => {
    requireLeaderMock.mockResolvedValue({
      orgId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await patchModule(patchReq({ title: "Sneaky Rename" }), {
      params: Promise.resolve({ id: "mod-1" }),
    });
    expect(res.status).toBe(403);
    expect(findOwnedModuleMock).not.toHaveBeenCalled();
    expect(prismaMock.courseModule.update).not.toHaveBeenCalled();
  });

  it("rejects an empty title with 400 and never calls update", async () => {
    const res = await patchModule(patchReq({ title: "" }), {
      params: Promise.resolve({ id: "mod-1" }),
    });
    expect(res.status).toBe(400);
    expect(prismaMock.courseModule.update).not.toHaveBeenCalled();
  });

  it("documents a gap: a whitespace-only title is NOT rejected server-side (zod min(1) counts spaces as length)", async () => {
    // The client-side ModuleBlock guards this (falls back to the prior title
    // before it ever PATCHes an emptied/whitespace field — see saveTitle()),
    // so the product surface is safe. But this route itself has no
    // server-side trim+min check, so any OTHER caller could set a
    // whitespace-only title. Documented here, not fixed — out of this
    // round's scope (see CONCERNS in the delivery report).
    const res = await patchModule(patchReq({ title: "   " }), {
      params: Promise.resolve({ id: "mod-1" }),
    });
    expect(res.status).toBe(200);
    expect(prismaMock.courseModule.update).toHaveBeenCalled();
  });
});
