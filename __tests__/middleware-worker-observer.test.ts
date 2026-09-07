import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const getToken = vi.hoisted(() => vi.fn());
vi.mock("next-auth/jwt", () => ({ getToken }));
import { middleware } from "@/middleware";
beforeEach(() => { vi.clearAllMocks(); getToken.mockResolvedValue({ role: "CREATOR", teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }] }); });
it("lets only the exact service GET reach its own secret guard without a session", async () => {
  const response = await middleware(new NextRequest("https://app.test/api/cron/worker-observer"));
  expect(response.headers.get("x-middleware-next")).toBe("1");
  expect(getToken).not.toHaveBeenCalled();
});
it("does not exempt sibling, nested or write routes from existing role confinement", async () => {
  for (const [path, method] of [["/api/cron/worker-observer/other", "GET"], ["/api/cron/other", "GET"], ["/api/cron/worker-observer", "POST"]]) {
    const response = await middleware(new NextRequest(`https://app.test${path}`, { method }));
    expect(response.status).toBe(403);
  }
});
