import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { actor, mocks, setupMcp, user } from "./mcp-fixture";
import { getMe } from "../tools/me";
import { dailyCap } from "../result";
import { mcpAvailableFor } from "../config";

beforeEach(setupMcp);
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
it.each([null, "Not/A_Timezone", "America/Los_Angeles"])("handles stored timezone %s", async timezone => {
  mocks.prisma.user.findUnique.mockImplementation(async ({ where }) => ({ ...user(where.id), timezone }));
  const result = await getMe.handler({}, await actor());
  expect(result).toMatchObject({ structuredContent: { user: {
    timezone: timezone === "America/Los_Angeles" ? timezone : "America/New_York",
    timezoneAssumed: timezone !== "America/Los_Angeles",
  } } });
  await expect(dailyCap("user-1")).resolves.toMatchObject({ used: 3, limit: 20 });
});
it.each([{ limit: 40, usedToday: 39, remaining: 1 }, { limit: Infinity, usedToday: 0, remaining: Infinity }])("uses the gate allowance for get_me and dailyCap: %j", async allowance => {
  mocks.allowance.mockResolvedValue(allowance);
  const result = await getMe.handler({}, await actor());
  const limit = Number.isFinite(allowance.limit) ? allowance.limit : null;
  expect(result).toMatchObject({ structuredContent: { posting: { postsPerDay: limit, usedToday: allowance.usedToday } } });
  await expect(dailyCap("user-1")).resolves.toMatchObject({ limit, used: allowance.usedToday });
  expect(mocks.allowance.mock.calls).toEqual([["user-1"], ["user-1"]]);
  expect(mocks.count).not.toHaveBeenCalled();
});
it("logs only the error class for invalid issuer configuration", async () => {
  vi.stubEnv("MCP_ISSUER", "PRIVATE INVALID ISSUER");
  expect(await mcpAvailableFor("user-1")).toBe(false);
  expect(vi.mocked(console.error).mock.calls).toEqual([[JSON.stringify({ evt: "mcp.config_error", error: "Error" })]]);
});
