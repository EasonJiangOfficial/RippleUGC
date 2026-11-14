import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ settings: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique: mocks.user } } }));
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: mocks.settings }));

import { mcpAvailableFor, mcpIssuer, mcpMode, mcpResource } from "../config";

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("MCP_ISSUER", "https://www.rippleugc.com");
  mocks.settings.mockResolvedValue({ mcpConnectorMode: "OFF" });
  mocks.user.mockResolvedValue({ adminRole: "USER" });
});
afterEach(() => vi.unstubAllEnvs());

it("leaves the connector absent when no issuer is configured", async () => {
  vi.stubEnv("MCP_ISSUER", undefined);
  vi.stubEnv("NEXTAUTH_URL", "https://untrusted.example");
  vi.stubEnv("VERCEL_URL", "https://untrusted.example");
  expect(mcpIssuer()).toBeNull();
  expect(mcpResource()).toBeNull();
  expect(await mcpAvailableFor("user")).toBe(false);
  expect(mocks.settings).not.toHaveBeenCalled();
});

it.each(["https://www.rippleugc.com", "https://qa.example", "http://localhost:3000", "http://127.0.0.1:3000"])("accepts issuer %s", (issuer) => {
  vi.stubEnv("MCP_ISSUER", `${issuer}/`);
  expect(mcpIssuer()).toBe(issuer);
  expect(mcpResource()).toBe(`${issuer}/api/mcp`);
});

it.each(["bad", "http://rippleugc.com", "http://localhost.evil.test", "http://[::1]", "ftp://localhost", "https://user:password@example.test", "https://example.test/path", "https://example.test/?query=yes", "https://example.test/#fragment"])("rejects invalid issuer %s", (issuer) => {
  vi.stubEnv("MCP_ISSUER", issuer);
  expect(() => mcpIssuer()).toThrow("MCP_ISSUER");
});

it.each(["OFF", "ADMIN", "ALL"])("reads %s through site settings", async (mode) => {
  mocks.settings.mockResolvedValue({ mcpConnectorMode: mode });
  expect(await mcpMode()).toBe(mode);
});

it("fails closed on an unknown mode and does not look up users when OFF", async () => {
  mocks.settings.mockResolvedValue({ mcpConnectorMode: "invalid" });
  expect(await mcpMode()).toBe("OFF");
  expect(await mcpAvailableFor("user")).toBe(false);
  expect(mocks.user).not.toHaveBeenCalled();
});

it.each(["USER", "PARTNER", "ADMIN"])("ADMIN rollout checks raw DB role %s", async (adminRole) => {
  mocks.settings.mockResolvedValue({ mcpConnectorMode: "ADMIN" });
  mocks.user.mockResolvedValue({ adminRole });
  expect(await mcpAvailableFor("user")).toBe(adminRole === "ADMIN");
  expect(mocks.user).toHaveBeenCalledWith({ where: { id: "user" }, select: { adminRole: true } });
});

it("ALL admits existing users only and rereads mode", async () => {
  mocks.settings.mockResolvedValue({ mcpConnectorMode: "ALL" });
  expect(await mcpAvailableFor("user")).toBe(true);
  mocks.user.mockResolvedValue(null);
  expect(await mcpAvailableFor("missing")).toBe(false);
  mocks.settings.mockResolvedValue({ mcpConnectorMode: "OFF" });
  expect(await mcpAvailableFor("user")).toBe(false);
});

it("a malformed MCP_ISSUER reads as unavailable instead of throwing (the Settings GET stays up)", async () => {
  vi.stubEnv("MCP_ISSUER", "ftp://not-an-https-origin");
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(mcpAvailableFor("u1")).resolves.toBe(false);
  expect(mocks.user).not.toHaveBeenCalled();
  error.mockRestore();
  vi.unstubAllEnvs();
});
