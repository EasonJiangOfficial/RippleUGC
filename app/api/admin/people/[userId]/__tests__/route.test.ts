import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mock = vi.hoisted(() => ({
  requireAdmin: vi.fn(), creator: vi.fn(), editor: vi.fn(),
}));
vi.mock("@/lib/admin-auth", () => ({ requireAdmin: mock.requireAdmin }));
vi.mock("@/lib/admin/person-reports", () => ({
  readCreatorPersonReport: mock.creator,
  readEditorPersonReport: mock.editor,
}));

import { GET } from "../route";

const request = (query: string) => new NextRequest(`http://localhost/api/admin/people/u1?${query}`);
const context = { params: Promise.resolve({ userId: "u1" }) };

describe("admin person report authorization and input", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.requireAdmin.mockResolvedValue({ error: null });
    mock.creator.mockResolvedValue({ view: "creator", user: { id: "u1" } });
    mock.editor.mockResolvedValue({ view: "editor", user: { id: "u1" } });
  });

  it("uses the money grant for creator and editor page grant for editor", async () => {
    const creator = await GET(request("view=creator&ledgerPage=2&dealsPage=3"), context);
    expect(creator.status).toBe(200);
    expect(creator.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mock.requireAdmin).toHaveBeenCalledWith("manage.credits");
    expect(mock.creator).toHaveBeenCalledWith("u1", 2, 3);
    await GET(request("view=editor&jobsPage=4&requestsPage=5"), context);
    expect(mock.requireAdmin).toHaveBeenLastCalledWith("page:editors");
    expect(mock.editor).toHaveBeenCalledWith("u1", 4, 5);
  });

  it.each([
    ["creator", "manage.credits"],
    ["editor", "page:editors"],
  ] as const)("does not fetch %s report when %s is denied", async (view, grant) => {
    mock.requireAdmin.mockImplementation(async (asked: string) => ({
      error: asked === grant ? NextResponse.json({ error: "Forbidden" }, { status: 403 }) : null,
    }));
    const response = await GET(request(`view=${view}`), context);
    expect(response.status).toBe(403);
    expect(mock.requireAdmin).toHaveBeenCalledWith(grant);
    expect(mock.creator).not.toHaveBeenCalled();
    expect(mock.editor).not.toHaveBeenCalled();
  });

  it("rejects unknown views and unbounded page values", async () => {
    expect((await GET(request("view=other"), context)).status).toBe(400);
    expect((await GET(request("view=editor&jobsPage=0"), context)).status).toBe(400);
    expect((await GET(request("view=editor&jobsPage=1000000"), context)).status).toBe(400);
    expect(mock.editor).not.toHaveBeenCalled();
  });

  it("returns 404 for a missing user", async () => {
    mock.editor.mockResolvedValue(null);
    expect((await GET(request("view=editor"), context)).status).toBe(404);
  });
});
