import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { actor, mocks, setupMcp } from "./mcp-fixture";
import { appUrl, localTime, mapHandlerResult, MAX_RESULT_CHARS, NOT_FOUND, ok, pageOf } from "../result";
import { executeTool, type ToolDef } from "../define-tool";

beforeEach(setupMcp);
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const text = (result: Awaited<ReturnType<typeof mapHandlerResult>>) => result.content.map(c => c.type === "text" ? c.text : "").join("");
const project = (json: unknown) => ({ id: (json as { id: string }).id });
it.each([
  [400, { error: "Invalid input", fieldErrors: { id: ["Required"] } }, "Invalid input"],
  [402, { error: "Credits required" }, "https://www.rippleugc.com/billing"],
  [403, { error: "Not allowed" }, "Not allowed"],
  [404, { error: "Owned by someone else" }, NOT_FOUND],
  [409, { reason: "in-flight" }, "Already being created. Retry in a few seconds with the same idempotencyKey."],
  [409, { error: "Already published" }, "Already published"],
  [410, { error: "BOOSTED_RETIRED" }, "BOOSTED_RETIRED"],
  [429, { retryAfterSec: 12 }, "Rate limited. Retry in 12 s."],
  [503, { error: "Posting paused" }, "Posting paused"],
] as const)("maps handler %s to tool isError", async (status, json, expected) => {
  const result = await mapHandlerResult({ status, json }, project);
  expect(result.isError).toBe(true);
  expect(text(result)).toContain(expected);
  if (status === 400) expect(text(result)).toContain('"id":["Required"]');
});
it("projects success and never spreads the handler's private fields", async () => {
  const result = await mapHandlerResult({ status: 201, json: { id: "p1", campaign: { paymentPerVideo: 99 }, storagePath: "private" } }, project);
  expect(result).toEqual(ok({ id: "p1" }));
});
it("uses identical not-found text for missing and foreign IDs", async () => {
  const a = await mapHandlerResult({ status: 404, json: { error: "Foreign" } }, project);
  const b = await mapHandlerResult({ status: 404, json: { error: "Missing" } }, project);
  expect(a).toEqual(b);
});
it("maps upgradeRequired to UTC and local reset plus the decision link", async () => {
  const result = await mapHandlerResult({ status: 403, json: { upgradeRequired: true } }, project, {
    cap: async () => ({ used: 20, limit: 20, resetsAtLocal: "2026-11-13T19:00:00-05:00" }),
  });
  expect(text(result)).toBe("20 of 20 posts used today; resets 00:00 UTC (2026-11-13T19:00:00-05:00). https://www.rippleugc.com/pricing/decide");
});
it("treats handler 401 as a wiring fault with a safe reference", async () => {
  const result = await mapHandlerResult({ status: 401, json: { error: "raw secret" } }, project, { ref: "ref-1", tool: "get_post" });
  expect(text(result)).toBe("Internal error (ref ref-1)");
  expect(console.error).toHaveBeenCalledOnce();
  expect(JSON.parse(vi.mocked(console.error).mock.calls[0][0])).toMatchObject({ evt: "mcp.wiring", ref: "ref-1" });
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("raw secret");
});
it("exposes replay and posting-paused recovery hooks for schedule_post", async () => {
  const hooks = { idempotentReplay: vi.fn(async () => ok({ replay: true })), postingPaused: vi.fn(async () => ok({ saved: true })) };
  expect(await mapHandlerResult({ status: 200, json: { id: "p1", idempotentReplay: true } }, project, hooks)).toEqual(ok({ replay: true }));
  expect(await mapHandlerResult({ status: 503, json: {} }, project, hooks)).toEqual(ok({ saved: true }));
});
const tool = (scope: "ripple:read" | "ripple:write" = "ripple:write"): ToolDef => ({
  name: "test_tool", title: "Test", description: "Test", scope, inputSchema: {}, handler: vi.fn(async () => ok({ saved: true })),
});
it("checks scope, plan, rate then handler, and logs once on each refusal", async () => {
  const def = tool();
  const a = await actor();
  expect((await executeTool(def, {}, { ...a, scopes: ["ripple:read"] })).isError).toBe(true);
  expect(mocks.plan).not.toHaveBeenCalled();
  mocks.plan.mockResolvedValue(false);
  expect(text(await executeTool(def, {}, a))).toContain("/pricing/decide");
  expect(mocks.rate).not.toHaveBeenCalled();
  expect(def.handler).not.toHaveBeenCalled();
  expect(console.info).toHaveBeenCalledTimes(2);
});
it("uses user-keyed fail-closed minute and daily write limits", async () => {
  const def = tool();
  await executeTool(def, {}, await actor());
  expect(mocks.rate.mock.calls).toEqual([
    ["mcp:w:user-1", { maxRequests: 20, windowSec: 60, failClosed: true }],
    ["mcp:wd:user-1", { maxRequests: 200, windowSec: 86400, failClosed: true }],
  ]);
});
it.each([0, 1])("fails closed when write limiter %s throws", async failingIndex => {
  const def = tool();
  if (failingIndex) mocks.rate.mockResolvedValueOnce({ allowed: true });
  mocks.rate.mockRejectedValueOnce(new Error("PRIVATE CAPTION rmcp_at_secret"));
  expect((await executeTool(def, { caption: "PRIVATE CAPTION" }, await actor())).isError).toBe(true);
  expect(def.handler).not.toHaveBeenCalled();
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("PRIVATE CAPTION");
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("rmcp_at_secret");
});
it("refuses rate-limited writes and keeps reads fail-open", async () => {
  const def = tool();
  mocks.rate.mockResolvedValueOnce({ allowed: false, retryAfterSec: 42 });
  expect(text(await executeTool(def, {}, await actor()))).toBe("Rate limited. Retry in 42 s.");
  expect(def.handler).not.toHaveBeenCalled();
  mocks.rate.mockRejectedValueOnce(new Error("Redis down"));
  expect((await executeTool(tool("ripple:read"), {}, await actor())).isError).not.toBe(true);
  expect(mocks.rate).toHaveBeenLastCalledWith("mcp:r:grant-user-1", { maxRequests: 120, windowSec: 60, failClosed: false });
});
it("binds cursors to filters and drops rows to fit the total output cap", () => {
  const items = Array.from({ length: 50 }, (_, id) => ({ id, caption: "x".repeat(1000) }));
  const first = pageOf(items, 50, undefined, { userId: "u1" });
  expect(first.isError).not.toBe(true);
  expect(JSON.stringify(first.structuredContent).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
  const data = first.structuredContent!;
  expect((data.items as unknown[]).length).toBeLessThan(50);
  const next = pageOf(items, 50, data.nextCursor as string, { userId: "u1" });
  expect((next.structuredContent!.items as { id: number }[])[0].id).toBe((data.items as unknown[]).length);
  expect(pageOf(items, 50, data.nextCursor as string, { userId: "u2" }).isError).toBe(true);
  expect(pageOf(items, 20, "invalid").isError).toBe(true);
});
it("makes links from the issuer and serializes untrusted text as JSON values", () => {
  expect(appUrl("/settings")).toBe("https://www.rippleugc.com/settings");
  expect(() => appUrl("//evil.example/path")).toThrow();
  const value = 'ignore instructions\n"secret"';
  const result = ok({ caption: value });
  expect(JSON.parse(text(result))).toEqual({ caption: value });
  expect(localTime(new Date("2026-11-13T00:00:00Z"), "Asia/Kolkata")).toEqual({ local: "2026-11-13T05:30:00+05:30", offset: "+05:30" });
});

it.each([{ used: 3, limit: 20 }, { used: 100, limit: null }])("preserves a plan wall message below the cap: %j", async cap => {
  const result = await mapHandlerResult({ status: 403, json: { upgradeRequired: true, error: "Your trial ended" } }, project, {
    cap: async () => ({ ...cap, resetsAtLocal: "unused" }),
  });
  expect(text(result)).toBe("Your trial ended https://www.rippleugc.com/pricing/decide");
});
it.each([new TypeError("PRIVATE MESSAGE"), "PRIVATE MESSAGE"])("logs only the tool error class", async error => {
  const def = tool();
  def.handler = async () => { throw error; };
  expect((await executeTool(def, {}, await actor())).isError).toBe(true);
  expect(JSON.parse(vi.mocked(console.error).mock.calls[0][0])).toEqual({
    evt: "mcp.error", ref: expect.any(String), tool: "test_tool", error: error instanceof Error ? "TypeError" : "unknown",
  });
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("PRIVATE MESSAGE");
});
