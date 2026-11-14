import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { call, issuer, mocks, rawToken, request, setupMcp, token, user } from "./mcp-fixture";
import { DELETE, GET, OPTIONS, PATCH, POST, PUT } from "@/app/api/mcp/route";
import { currentMcpActor } from "../actor";
import { readTools } from "../tools/read";
import { writeTools } from "../tools/write";
import { orgTools } from "../tools/org";
import { ok } from "../result";
import { z } from "zod";

beforeEach(setupMcp);
afterEach(() => { readTools.length = 0; writeTools.length = 0; orgTools.length = 0; vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
it("uses the real SDK for tools/list and get_me even after plan lapse", async () => {
  mocks.plan.mockResolvedValue(false);
  mocks.posting.mockResolvedValue({ allowed: false, reason: "Plan expired" });
  const listed = await POST(request());
  expect(listed.status).toBe(200);
  // Registration order (server.ts): get_me, creator reads, coach tools, creator writes.
  // The fixture user is a creator with a write grant and no community lens.
  expect((await listed.json()).result.tools.map((t: { name: string }) => t.name)).toEqual(["get_me", ...readTools.map(t => t.name), ...writeTools.map(t => t.name)]);
  const res = await POST(request(call()));
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.result.isError).not.toBe(true);
  expect(body.result.structuredContent).toMatchObject({
    user: { id: "user-1", timezone: "America/New_York", timezoneAssumed: true },
    posting: { allowed: false, reason: "Plan expired", planEligible: false, usedToday: 3, postsPerDay: 20 },
  });
});
it("shows the UTC reset in the user's local date, including DST offsets", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-13T16:00:00Z"));
  const body = await (await POST(request(call()))).json();
  expect(body.result.structuredContent.posting.resetsAtLocal).toBe("2026-11-13T19:00:00-05:00");
  expect(body.result.structuredContent.now).toEqual({ utc: "2026-11-13T16:00:00.000Z", local: "2026-11-13T11:00:00-05:00", offset: "-05:00" });
  vi.setSystemTime(new Date("2026-07-13T16:00:00Z"));
  const summer = await (await POST(request(call()))).json();
  expect(summer.result.structuredContent.posting.resetsAtLocal).toBe("2026-07-13T20:00:00-04:00");
});
it("names the community selected by the existing leader guard", async () => {
  mocks.coach.mockResolvedValue(true);
  mocks.community.mockResolvedValue({ error: null, communityId: "oldest-community", communityName: "First community" });
  const body = await (await POST(request(call()))).json();
  expect(body.result.structuredContent.lenses.community).toEqual({ id: "oldest-community", name: "First community" });
});
it("reports gate cap exceptions without exposing the internal plan columns", async () => {
  mocks.prisma.user.findUnique.mockImplementation(async ({ where }) => ({ ...user(where.id), plan: "LITE", liteLegacyLimits: true }));
  mocks.allowance.mockResolvedValue({ limit: 40, usedToday: 7, remaining: 33 });
  let data = (await (await POST(request(call()))).json()).result.structuredContent;
  expect(data.posting.postsPerDay).toBe(40);
  expect(data.user).not.toHaveProperty("stripeSubscriptionId");
  mocks.prisma.user.findUnique.mockImplementation(async ({ where }) => ({ ...user(where.id), adminRole: "ADMIN" }));
  mocks.allowance.mockResolvedValue({ limit: Infinity, usedToday: 0, remaining: Infinity });
  data = (await (await POST(request(call()))).json()).result.structuredContent;
  expect(data.posting.postsPerDay).toBeNull();
});
it("returns no-store and no cookies on success and all failure paths", async () => {
  for (const res of [GET(), DELETE(), await POST(request()), await POST(request("{bad json")), await POST(request(undefined, { authorization: "" })), await POST(request(undefined, { origin: "https://evil.example" })), await POST(request(undefined, { cookie: "rc_impersonate=x" }))]) {
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.has("set-cookie")).toBe(false);
    expect(res.headers.has("access-control-allow-origin")).toBe(false);
  }
  expect(GET().status).toBe(405);
  expect(DELETE().status).toBe(405);
});
it("returns 401 rather than a login redirect and parses errors only after authentication", async () => {
  const res = await POST(request("{bad json", { authorization: "" }));
  expect(res.status).toBe(401);
  expect(res.headers.has("location")).toBe(false);
  const parse = await POST(request("{bad json"));
  expect(parse.status).toBe(400);
  expect(await parse.json()).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32700 } });
});
it("caps a 300 KB chunked body without Content-Length", async () => {
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    for (let i = 0; i < 30; i++) controller.enqueue(new Uint8Array(10240));
    controller.close();
  } });
  const req = new Request(`${issuer}/api/mcp`, { method: "POST", headers: { authorization: `Bearer ${rawToken}` }, body, duplex: "half" } as RequestInit);
  expect(req.headers.has("content-length")).toBe(false);
  const res = await POST(req);
  expect(res.status).toBe(413);
  expect(res.headers.get("cache-control")).toBe("no-store");
});
it("rejects unsupported protocol headers with exactly one event", async () => {
  const res = await POST(request(undefined, { "MCP-Protocol-Version": "2026-07-28" }));
  expect(res.status).toBe(400);
  const events = vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(line));
  expect(events.filter(event => event.evt === "mcp.protocol_reject")).toEqual([{ evt: "mcp.protocol_reject", protocolVersion: "2026-07-28" }]);
});
it("scope-checks each batch member before the SDK and hides write tools", async () => {
  const handler = vi.fn(async () => ok({ saved: true }));
  writeTools.push({ name: "cancel_post", title: "Cancel", description: "Cancel a post", inputSchema: {}, scope: "ripple:write", handler });
  mocks.prisma.mcpToken.findUnique.mockResolvedValue(token("user-1", ["ripple:read"]));
  const list = await (await POST(request())).json();
  expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(["get_me"]);
  const res = await POST(request([call(), { ...call("cancel_post"), id: 2 }]));
  expect(res.status).toBe(403);
  expect(handler).not.toHaveBeenCalled();
});
it("real SDK handlers retain the real actor through interleaved requests", async () => {
  const secondToken = `rmcp_at_${"b".repeat(43)}`;
  const { hashToken } = await import("../tokens");
  mocks.prisma.mcpToken.findUnique.mockImplementation(async ({ where }) => token(where.tokenHash === hashToken(secondToken) ? "user-2" : "user-1"));
  let entered = 0;
  let release!: () => void;
  const bothEntered = new Promise<void>(resolve => { release = resolve; });
  readTools.push({ name: "actor_probe", title: "Probe", description: "Test actor", scope: "ripple:read", inputSchema: {}, async handler() {
    const before = currentMcpActor()?.userId;
    if (++entered === 2) release();
    await bothEntered;
    return ok({ before, after: currentMcpActor()?.userId });
  } });
  const responses = await Promise.all([
    POST(request(call("actor_probe"))),
    POST(request(call("actor_probe"), { authorization: `Bearer ${secondToken}` })),
  ]);
  const bodies = await Promise.all(responses.map(res => res.json()));
  expect(bodies.map(body => body.result.structuredContent)).toEqual([
    { before: "user-1", after: "user-1" }, { before: "user-2", after: "user-2" },
  ]);
  expect(currentMcpActor()).toBeUndefined();
});
it("keeps handler 401 and 403 inside a 200 tool result", async () => {
  for (const status of [401, 403]) {
    readTools.push({ name: `inner_${status}`, title: "Inner handler", description: "Test error mapping", scope: "ripple:read", inputSchema: {}, async handler() { return { status, json: { error: "Refused" }, project: () => ({}) }; } });
    const response = await POST(request(call(`inner_${status}`)));
    expect(response.status).toBe(200);
    expect((await response.json()).result.isError).toBe(true);
  }
});
it("logs protocol and argument keys without values", async () => {
  readTools.push({ name: "log_probe", title: "Probe", description: "Logging probe", scope: "ripple:read", inputSchema: { caption: z.string() }, async handler() { return ok({ done: true }); } });
  await POST(request(call("log_probe", { caption: "PRIVATE CAPTION" }), { "mcp-protocol-version": "2025-03-26" }));
  const calls = vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(line)).filter(event => event.evt === "mcp.call");
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ tool: "log_probe", userId: "user-1", grantId: "grant-user-1", client: "claude", protocolVersion: "2025-03-26", outcome: "success", status: 200, argKeys: ["caption"] });
  expect(JSON.stringify(calls)).not.toContain("PRIVATE CAPTION");
});

it.each([false, true])("negotiates initialize with a newer header (array=%s)", async batch => {
  const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: {
    protocolVersion: "2026-07-28", capabilities: {}, clientInfo: { name: "test", version: "1" },
  } };
  const response = await POST(request(batch ? [init] : init, { "MCP-Protocol-Version": "2026-07-28" }));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.result.protocolVersion).toBe("2025-11-25");
  expect(console.info).not.toHaveBeenCalled();
});
it("does not label malformed JSON-RPC without a header as a protocol rejection", async () => {
  const response = await POST(request({ unexpected: true }));
  expect(response.status).toBe(400);
  expect(vi.mocked(console.info).mock.calls.filter(([line]) => JSON.parse(line).evt === "mcp.protocol_reject")).toEqual([]);
});
it.each([GET, DELETE, OPTIONS, PUT, PATCH])("unsupported methods are no-store and hidden when unconfigured: %s", handler => {
  expect(handler().status).toBe(405);
  expect(handler().headers.get("cache-control")).toBe("no-store");
  vi.stubEnv("MCP_ISSUER", "");
  expect(handler().status).toBe(404);
  expect(handler().headers.get("cache-control")).toBe("no-store");
});
it.each([new TypeError("PRIVATE MESSAGE"), "PRIVATE MESSAGE"])("logs only the transport error class", async error => {
  mocks.prisma.mcpToken.findUnique.mockRejectedValueOnce(error);
  const response = await POST(request());
  expect(response.status).toBe(500);
  const event = JSON.parse(vi.mocked(console.error).mock.calls[0][0]);
  expect(event).toEqual({ evt: "mcp.error", ref: expect.any(String), error: error instanceof Error ? "TypeError" : "unknown" });
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("PRIVATE MESSAGE");
});
