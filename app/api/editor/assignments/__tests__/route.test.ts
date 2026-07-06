import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireHeadEditor = vi.hoisted(() => vi.fn());
const mockGetOrgEditorData = vi.hoisted(() => vi.fn());

vi.mock("@/lib/editor/auth", () => ({
  requireHeadEditor: () => mockRequireHeadEditor(),
}));

vi.mock("@/lib/editor/assignments", () => ({
  getOrgEditorData: (...args: unknown[]) => mockGetOrgEditorData(...args),
  assignEditorToStudent: vi.fn(),
  unassignEditor: vi.fn(),
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireHeadEditor.mockResolvedValue({
    brandId: "org1",
    error: null,
  });
  mockGetOrgEditorData.mockResolvedValue({ editors: [], students: [], assignments: [] });
});

describe("GET /api/editor/assignments", () => {
  it("returns org editor data for head editor", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(mockGetOrgEditorData).toHaveBeenCalledWith("org1");
  });

  it("403 when not head editor", async () => {
    mockRequireHeadEditor.mockResolvedValue({
      brandId: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await GET();
    expect(res.status).toBe(403);
  });
});
