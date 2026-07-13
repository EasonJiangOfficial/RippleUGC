/**
 * Tests for PATCH /api/targets/[id]. This route had ZERO try/catch before
 * the tranche-1 JSON error boundary sweep (a Prisma throw would have
 * produced a bodyless response — the "Unexpected end of JSON input" bug —
 * and a malformed body threw an uncaught SyntaxError). Covers ownership
 * scoping, malformed/empty body handling via parseJsonBody, validation, and
 * the boundary's 500 mapping when the underlying Prisma update rejects.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    postTarget: { findFirst: vi.fn(), update: vi.fn() },
  },
  requireSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));

import { PATCH } from "../route";

const USER = "user-1";
const OTHER_USER = "user-2";
const TARGET_ID = "target-1";

function patchReq(body?: unknown, raw?: string) {
  return new NextRequest(`http://localhost/api/targets/${TARGET_ID}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function params(id = TARGET_ID) {
  return { params: Promise.resolve({ id }) };
}

function ownedTarget() {
  return {
    id: TARGET_ID,
    viewCount: 10,
    scheduledPost: { userId: USER },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER, error: null });
  mocks.prisma.postTarget.findFirst.mockResolvedValue(ownedTarget());
  mocks.prisma.postTarget.update.mockResolvedValue({ ...ownedTarget(), viewCount: 500 });
});

describe("PATCH /api/targets/[id]", () => {
  it("updates viewCount for a target the caller owns (200)", async () => {
    const res = await PATCH(patchReq({ viewCount: 500 }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.postTarget.update).toHaveBeenCalledWith({
      where: { id: TARGET_ID },
      data: { viewCount: 500 },
    });
    const body = await res.json();
    expect(body.viewCount).toBe(500);
  });

  it("returns 404 when the target doesn't exist", async () => {
    mocks.prisma.postTarget.findFirst.mockResolvedValue(null);
    const res = await PATCH(patchReq({ viewCount: 5 }), params());
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: "Not found" });
    expect(mocks.prisma.postTarget.update).not.toHaveBeenCalled();
  });

  it("returns 404 (not 403) when the target belongs to a DIFFERENT user (cross-tenant IDOR guard)", async () => {
    mocks.prisma.postTarget.findFirst.mockResolvedValue({
      id: TARGET_ID,
      viewCount: 10,
      scheduledPost: { userId: OTHER_USER },
    });
    const res = await PATCH(patchReq({ viewCount: 999 }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.postTarget.update).not.toHaveBeenCalled();
  });

  it("returns 400 on a negative viewCount (fails schema validation)", async () => {
    const res = await PATCH(patchReq({ viewCount: -1 }), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.postTarget.update).not.toHaveBeenCalled();
  });

  it("returns 400 on a non-integer viewCount", async () => {
    const res = await PATCH(patchReq({ viewCount: 1.5 }), params());
    expect(res.status).toBe(400);
  });

  it("returns 400 with { error: \"Invalid JSON body\" } on unparseable JSON — never an empty/bodyless response", async () => {
    const res = await PATCH(patchReq(undefined, "{not valid json,,,"), params());
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Invalid JSON body" });
  });

  it("returns 400 with { error: \"Invalid JSON body\" } on a completely empty body", async () => {
    const res = await PATCH(patchReq(undefined, ""), params());
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: "Invalid JSON body" });
  });

  it("MUTATION-TARGET: maps a rejected Prisma update to 500 with a generic JSON body, never an empty one, and logs server-side", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.prisma.postTarget.update.mockRejectedValue(
      new Error("connection terminated unexpectedly"),
    );

    const res = await PATCH(patchReq({ viewCount: 42 }), params());

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "Internal server error" });
    expect(consoleErrorSpy).toHaveBeenCalled();
    // Never leaks the raw DB error message into the client-facing body.
    const body = await (await PATCH(patchReq({ viewCount: 42 }), params())).text();
    expect(body).not.toContain("connection terminated");

    consoleErrorSpy.mockRestore();
  });

  it("maps a rejected ownership lookup (findFirst throws) to 500 as well", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.prisma.postTarget.findFirst.mockRejectedValue(new Error("db down"));

    const res = await PATCH(patchReq({ viewCount: 1 }), params());

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "Internal server error" });
  });
});
