import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireHeadEditor = vi.hoisted(() => vi.fn());
const mockGetOrgEditorData = vi.hoisted(() => vi.fn());

vi.mock("@/lib/editor/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/editor/auth")>();
  return {
    ...actual,
    requireHeadEditor: () => mockRequireHeadEditor(),
  };
});

vi.mock("@/lib/editor/assignments", () => ({
  getOrgEditorData: (...args: unknown[]) => mockGetOrgEditorData(...args),
  assignEditorToStudent: vi.fn(),
  unassignEditor: vi.fn(),
}));

import { GET } from "../route";

function makeGetRequest(url = "http://localhost/api/editor/assignments") {
  return new NextRequest(url);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireHeadEditor.mockResolvedValue({
    brandId: "org1",
    brandIds: ["org1"],
    headEditorBrandIds: ["org1"],
    error: null,
  });
  mockGetOrgEditorData.mockResolvedValue({ editors: [], students: [], assignments: [] });
});

describe("GET /api/editor/assignments", () => {
  it("returns org editor data for head editor", async () => {
    const res = await GET(makeGetRequest());
    expect(res.status).toBe(200);
    expect(mockGetOrgEditorData).toHaveBeenCalledWith("org1");
  });

  it("403 when not head editor", async () => {
    mockRequireHeadEditor.mockResolvedValue({
      brandId: null,
      brandIds: null,
      headEditorBrandIds: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await GET(makeGetRequest());
    expect(res.status).toBe(403);
  });
});
