/**
 * REGRESSION (QA editing-assignment-10) — an admin "logged in as" an editor
 * must not be able to hand that editor's claimed job back to the pool.
 *
 * `releaseEditRequestByEditor` (lib/editor/requests.ts) writes the EDITOR's id
 * onto three things that judge them: `EditRequestIssue.actorUserId`, the
 * FORFEIT (`EditorEarning.forfeitedByUserId` — real pay), and the notification
 * the editor then reads ("You handed this job back… You forfeit $3.50"). It
 * also feeds the owner's "editors that are cancelling a lot" stat. Under
 * act-as every one of those blamed the editor for something an admin did, and
 * only the `AdminImpersonationSession` row knew otherwise.
 *
 * REFUSED rather than re-attributed: neither the earning nor the issue has an
 * actor column that could hold the real admin, and adding one to a money model
 * to legitimise a write nobody asked for is the wrong trade. The CREATOR's own
 * re-pool of a late job (`repoolLateEditRequest`, PATCH
 * /api/editing/requests/[id]) is a different actor writing a different reason
 * and is untouched by this guard.
 *
 * ⚠️ ORDER IS THE ASSERTION. A 403 after the release would leave the job
 * re-pooled and the pay forfeited, so the refusal case asserts the domain call
 * never ran.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireEditor = vi.hoisted(() =>
  vi.fn(async () => ({
    userId: "editor-1",
    brandId: "brand-1",
    error: null as unknown,
  })),
);
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => mockRequireEditor(),
}));

const mockGuardAdminImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<NextResponse | null>>(async () => null),
);
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardAdminImpersonation(),
}));

const mockCheckRateLimit = vi.hoisted(() =>
  vi.fn(async () => ({ allowed: true, retryAfterSec: 0 })),
);
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: () => mockCheckRateLimit(),
}));

const mockRelease = vi.hoisted(() =>
  vi.fn(async () => ({
    ok: true as const,
    editRequestId: "req-1",
    activeClaims: 2,
    maxActiveClaims: 6,
  })),
);
vi.mock("@/lib/editor/requests", () => ({
  releaseEditRequestByEditor: () => mockRelease(),
}));

const route = await import("@/app/api/editor/requests/[id]/release/route");

const post = () =>
  route.POST(
    new NextRequest("http://localhost/api/editor/requests/req-1/release", {
      method: "POST",
      body: JSON.stringify({ reasonCode: "TOO_BUSY" }),
      headers: { "content-type": "application/json" },
    }),
    { params: Promise.resolve({ id: "req-1" }) } as never,
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockGuardAdminImpersonation.mockResolvedValue(null);
});

describe("POST /api/editor/requests/[id]/release — admin act-as wall", () => {
  it("refuses with the guard's 403 and never releases or forfeits", async () => {
    mockGuardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    const res = await post();

    expect(res.status).toBe(403);
    expect(mockGuardAdminImpersonation).toHaveBeenCalled();
    expect(mockRelease).not.toHaveBeenCalled();
  });

  it("still lets the editor themself release (the guard returns null)", async () => {
    const res = await post();

    expect(res.status).toBe(200);
    expect(mockGuardAdminImpersonation).toHaveBeenCalled();
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });

  it("is asked BEFORE the rate limiter, so a walled admin never burns the editor's quota", async () => {
    mockGuardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    await post();

    expect(mockCheckRateLimit).not.toHaveBeenCalled();
  });
});
