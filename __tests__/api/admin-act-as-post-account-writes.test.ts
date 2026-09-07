import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  guard: vi.fn(),
  post: vi.fn(),
  campaign: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: () => mocks.session() }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: () => mocks.guard() }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  scheduledPost: { findFirst: (...args: unknown[]) => mocks.post(...args) },
  campaign: { findFirst: (...args: unknown[]) => mocks.campaign(...args) },
} }));

const posts = await import("@/app/api/posts/[id]/route");
const accounts = await import("@/app/api/campaigns/[id]/accounts/route");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ userId: "creator-test", error: null });
  mocks.guard.mockResolvedValue(null);
  mocks.post.mockResolvedValue(null);
  mocks.campaign.mockResolvedValue(null);
});

const cases = [
  { name: "DELETE post", method: "DELETE", run: posts.DELETE, read: mocks.post },
  { name: "POST campaign account", method: "POST", run: accounts.POST, read: mocks.campaign },
] as const;

for (const entry of cases) {
  describe(`${entry.name} admin act-as boundary`, () => {
    const request = () => new NextRequest("http://localhost/api/test", {
      method: entry.method,
      ...(entry.method === "POST" ? { body: JSON.stringify({ accountId: "account-test" }), headers: { "content-type": "application/json" } } : {}),
    });
    const params = () => ({ params: Promise.resolve({ id: "resource-test" }) });

    it("refuses a live act-as session before reading or mutating the creator's resources", async () => {
      mocks.guard.mockResolvedValue(NextResponse.json({ error: "Read-only impersonation" }, { status: 403 }));
      const response = await entry.run(request(), params());
      expect(response.status).toBe(403);
      expect(mocks.guard).toHaveBeenCalledTimes(1);
      expect(entry.read).not.toHaveBeenCalled();
    });

    it("keeps normal creator ownership lookup and missing-resource response", async () => {
      const response = await entry.run(request(), params());
      expect(response.status).toBe(404);
      expect(mocks.guard).toHaveBeenCalledTimes(1);
      expect(entry.read).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "resource-test", userId: "creator-test" } }));
    });

    it("preserves unauthenticated refusal before the impersonation guard", async () => {
      mocks.session.mockResolvedValue({ userId: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) });
      const response = await entry.run(request(), params());
      expect(response.status).toBe(401);
      expect(mocks.guard).not.toHaveBeenCalled();
      expect(entry.read).not.toHaveBeenCalled();
    });
  });
}
