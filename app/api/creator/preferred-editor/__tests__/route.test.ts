import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));

const mockFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...args: unknown[]) => mockFindUnique(...args) } },
}));

const mockSetPreferred = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/creator-roster", () => ({
  setCreatorPreferredEditor: (...args: unknown[]) => mockSetPreferred(...args),
}));

import { PUT } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "c1", error: null });
  mockFindUnique.mockResolvedValue({ role: "CREATOR" });
  mockSetPreferred.mockResolvedValue({ status: "ok" });
});

describe("PUT /api/creator/preferred-editor", () => {
  it("sets preferred editor", async () => {
    const res = await PUT(
      new Request("http://localhost/api/creator/preferred-editor", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgId: "org1", editorUserId: "ed1" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(mockSetPreferred).toHaveBeenCalledWith("c1", "org1", "ed1");
  });

  it("404 when not org member", async () => {
    mockSetPreferred.mockResolvedValue({ status: "not-member" });
    const res = await PUT(
      new Request("http://localhost/api/creator/preferred-editor", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgId: "org1", editorUserId: "ed1" }),
      }),
    );
    expect(res.status).toBe(404);
  });
});
