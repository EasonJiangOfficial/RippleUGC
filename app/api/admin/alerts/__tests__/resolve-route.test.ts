/**
 * POST /api/admin/alerts/[id]/resolve — the ONLY operator-driven closer.
 *
 * Everything else that can close a SystemAlert is code: `noteAlertRecovery`
 * (a success on the same path), the staleness sweep in
 * lib/alerts/auto-resolve.ts, and ~30 hand-written `resolveAlert` call sites.
 * 108 of the 141 codes in lib/alerts/registry.ts have NO closer at all, so for
 * those this endpoint is the only thing standing between the board and a badge
 * that never clears. That makes its guard and its audit stamp worth pinning.
 *
 * What is pinned here:
 *   - it is gated on the SAME grant the feed's GET uses (`page:system-health`),
 *     so an operator who can read the board can clear it and nobody else can;
 *   - a refused caller's request NEVER REACHES PRISMA — the 403 is returned
 *     before any write is attempted;
 *   - the close records WHO (`resolvedBy` = the admin's user id) and WHEN
 *     (`resolvedAt`), conditioned on `resolvedAt: null` so two admins clicking
 *     at once cannot overwrite the first one's stamp;
 *   - an already-resolved row is a 200 no-op that keeps the ORIGINAL stamp;
 *   - an unknown id is a 404, not a silent success.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const updateManyMock = vi.hoisted(() => vi.fn());
const findUniqueMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    systemAlert: {
      updateMany: (...args: unknown[]) => updateManyMock(...args),
      findUnique: (...args: unknown[]) => findUniqueMock(...args),
    },
  },
}));

import { POST } from "@/app/api/admin/alerts/[id]/resolve/route";

function makeReq(): NextRequest {
  return new NextRequest("http://localhost/api/admin/alerts/a1/resolve", {
    method: "POST",
  });
}
function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

const OPEN_ROW = {
  id: "a1",
  severity: "ERROR",
  source: "worker/scrape-creator",
  code: "SCRAPE_FAILED",
  resolvedAt: null,
  resolvedBy: null,
  reopenCount: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  updateManyMock.mockResolvedValue({ count: 1 });
  findUniqueMock.mockResolvedValue({
    ...OPEN_ROW,
    resolvedAt: new Date("2026-09-10T10:00:00.000Z"),
    resolvedBy: "u-admin",
  });
});

describe("POST /api/admin/alerts/[id]/resolve", () => {
  it("is gated on the same grant the feed's GET uses", async () => {
    await POST(makeReq(), ctx("a1"));
    expect(requireAdminMock).toHaveBeenCalledWith("page:system-health");
  });

  it("records WHO resolved it and WHEN, only while the row is still open", async () => {
    const res = await POST(makeReq(), ctx("a1"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ alreadyResolved: false });

    expect(updateManyMock).toHaveBeenCalledTimes(1);
    const arg = updateManyMock.mock.calls[0][0] as {
      where: { id: string; resolvedAt: null };
      data: { resolvedAt: Date; resolvedBy: string };
    };
    expect(arg.where).toEqual({ id: "a1", resolvedAt: null });
    expect(arg.data.resolvedBy).toBe("u-admin");
    expect(arg.data.resolvedAt).toBeInstanceOf(Date);
  });

  it("REFUSES a non-admin, and does not touch the database doing it", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json(
        { error: "Forbidden", need: ["page:system-health"] },
        { status: 403 },
      ),
    });

    const res = await POST(makeReq(), ctx("a1"));

    expect(res.status).toBe(403);
    // The tripwire: the guard returns BEFORE any write is attempted.
    expect(updateManyMock).not.toHaveBeenCalled();
    expect(findUniqueMock).not.toHaveBeenCalled();
  });

  it("REFUSES a signed-out caller the same way", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(makeReq(), ctx("a1"));
    expect(res.status).toBe(401);
    expect(updateManyMock).not.toHaveBeenCalled();
  });

  it("an already-resolved row is a 200 no-op that KEEPS the first admin's stamp", async () => {
    updateManyMock.mockResolvedValue({ count: 0 });
    findUniqueMock.mockResolvedValue({
      ...OPEN_ROW,
      resolvedAt: new Date("2026-09-09T00:00:00.000Z"),
      resolvedBy: "u-first-admin",
    });

    const res = await POST(makeReq(), ctx("a1"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      alreadyResolved: boolean;
      alert: { resolvedBy: string };
    };
    expect(body.alreadyResolved).toBe(true);
    expect(body.alert.resolvedBy).toBe("u-first-admin");
    // One conditional UPDATE, and no second write to overwrite the stamp.
    expect(updateManyMock).toHaveBeenCalledTimes(1);
  });

  it("an unknown id is a 404, not a silent success", async () => {
    updateManyMock.mockResolvedValue({ count: 0 });
    findUniqueMock.mockResolvedValue(null);
    const res = await POST(makeReq(), ctx("nope"));
    expect(res.status).toBe(404);
  });
});
