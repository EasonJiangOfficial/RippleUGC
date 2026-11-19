import { afterEach, expect, it, vi } from "vitest";

// `next build` imports every route module to collect page data. Preview builds
// have no MCP_ISSUER, so any MCP module that calls appUrl() at import time fails
// every preview deploy ("Failed to collect page data for /api/mcp", PR #1933).
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([
  ["the /api/mcp route", () => import("@/app/api/mcp/route")],
  ["lib/mcp/tools/read", () => import("../tools/read")],
  ["lib/mcp/tools/write", () => import("../tools/write")],
  ["lib/mcp/tools/org", () => import("../tools/org")],
  ["lib/mcp/tools/me", () => import("../tools/me")],
  ["lib/mcp/instructions", () => import("../instructions")],
] as const)("%s imports with MCP_ISSUER unset", async (_name, load) => {
  vi.stubEnv("MCP_ISSUER", "");
  vi.resetModules();
  await expect(load()).resolves.toBeDefined();
});
