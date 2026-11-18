import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { actor, mocks, request, setupMcp, token } from "./mcp-fixture";
import { GET as publishedGet } from "@/app/api/dashboard/latest-posts/route";
import { executeTool } from "../define-tool";

// No route dependencies, service clients or real database calls in catalog tests.
vi.mock("@/app/api/posts/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/posts/[id]/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/posts/[id]/view-history/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/accounts/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/campaigns/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/campaigns/[id]/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/campaigns/[id]/stats/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/dashboard/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/dashboard/latest-posts/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/dashboard/analytics-bands/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/dashboard/top-videos/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/finances/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/videos/import/[id]/route", () => ({ GET: vi.fn() }));
vi.mock("@/app/api/accounts/[id]/tiktok-creator-info/route", () => ({ GET: vi.fn() }));

import { POST } from "@/app/api/mcp/route";
import { readTools } from "../tools/read";

beforeEach(setupMcp);
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const names = new Set(readTools.map(t => t.name));
async function list() {
  const response = await POST(request());
  expect(response.status).toBe(200);
  const body = await response.json();
  return (body.result?.tools ?? []).filter((tool: { name: string }) => names.has(tool.name));
}

it("snapshots creator read tools through the real SDK, including hints, security schemes and schemas", async () => {
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(token("user-1", ["ripple:read"]));
  const tools = await list();
  expect(tools).toHaveLength(14);
  expect(tools).toMatchSnapshot();
});

it("snapshots published rows with PlatformPost ids", async () => {
  vi.mocked(publishedGet).mockResolvedValue(NextResponse.json({ posts: [{ postId: "platform-post-1", platform: "INSTAGRAM" }], total: 1 }));
  const result = await executeTool(readTools.find(t => t.name === "list_published_posts")!, {}, await actor());
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchSnapshot();
});

it("registers the same reads for dual creator/coach users and no reads for coach-only users", async () => {
  const creatorTools = await list();
  mocks.coach.mockResolvedValue(true);
  expect(await list()).toEqual(creatorTools);
  mocks.creator.mockResolvedValue(false);
  expect(await list()).toEqual([]);
});

it("the SDK rejects published limit 49 and malformed cuid ids before a handler", async () => {
  for (const [name, args] of [["list_published_posts", { limit: 49 }], ["get_post", { postId: "not-a-cuid" }]]) {
    const response = await POST(request({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }));
    const body = await response.json();
    expect(body.result.isError).toBe(true);
    expect(JSON.stringify(body)).toContain(name === "get_post" ? "cuid" : "48");
  }
});
