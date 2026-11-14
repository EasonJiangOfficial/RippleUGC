import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { callRoute } from "../call-route";

beforeEach(() => vi.stubEnv("MCP_ISSUER", "https://www.rippleugc.com"));
afterEach(() => vi.unstubAllEnvs());
it("passes only content-type, promised params, query and JSON to the handler", async () => {
  const handler = vi.fn(async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
    expect(req).toBeInstanceOf(NextRequest);
    expect([...req.headers]).toEqual([["content-type", "application/json"]]);
    expect(context.params).toBeInstanceOf(Promise);
    expect(await context.params).toEqual({ id: "post-1" });
    expect(req.url).toBe("https://www.rippleugc.com/api/posts/post-1?enabled=true&limit=20");
    expect(await req.json()).toEqual({ scheduledAt: "2026-11-20T15:00:00.000Z" });
    return Response.json({ id: "post-1" }, { status: 201, headers: { "set-cookie": "never=forwarded" } });
  });
  expect(await callRoute(handler, { method: "PATCH", path: "/api/posts/post-1", query: { enabled: true, limit: 20, absent: undefined }, params: { id: "post-1" }, body: { scheduledAt: "2026-11-20T15:00:00.000Z" } })).toEqual({ status: 201, json: { id: "post-1" } });
});
it("does not permit a synthetic URL to override the issuer", async () => {
  const handler = vi.fn();
  await expect(callRoute(handler, { method: "GET", path: "https://evil.example/api/posts" })).rejects.toThrow("MCP_ISSUER");
  expect(handler).not.toHaveBeenCalled();
});
