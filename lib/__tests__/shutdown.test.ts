import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  getServerSession: vi.fn(),
  verifyAccessToken: vi.fn(),
  buildActorSession: vi.fn(),
  magicLink: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    siteSettings: { findUnique: mocks.settings },
    portfolioMagicLink: { findUnique: mocks.magicLink, update: vi.fn(async () => ({})) },
  },
}));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/admin/effective-user", () => ({
  resolveEffectiveSession: async (session: unknown) => ({ session, userId: null, actingAsTarget: false }),
}));
vi.mock("@/lib/mcp/actor", () => ({
  currentMcpActor: () => null,
  buildActorSession: mocks.buildActorSession,
}));
vi.mock("@/lib/mcp/config", () => ({
  mcpIssuer: () => "https://www.rippleugc.com",
  mcpMode: async () => "ON",
  mcpAvailableFor: async () => true,
}));
vi.mock("@/lib/mcp/tokens", () => ({ verifyAccessToken: mocks.verifyAccessToken }));

import {
  isShutDown,
  isShutOut,
  resetShutdownCache,
  SHUTDOWN_CACHE_MS,
  SHUTDOWN_MESSAGE,
} from "@/lib/shutdown";
import { requireSession } from "@/lib/session";
import { authenticateMcpRequest } from "@/lib/mcp/auth";
import { generateRawToken, hashToken, verifyMagicLink } from "@/lib/portfolio/magic-link";

const T0 = 1_800_000_000_000;

beforeEach(() => {
  vi.clearAllMocks();
  resetShutdownCache();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("isShutDown", () => {
  it("reads maintenanceMode once per cache window", async () => {
    mocks.settings.mockResolvedValue({ maintenanceMode: true });
    expect(await isShutDown(T0)).toBe(true);
    expect(await isShutDown(T0 + SHUTDOWN_CACHE_MS - 1)).toBe(true);
    expect(mocks.settings).toHaveBeenCalledTimes(1);

    mocks.settings.mockResolvedValue({ maintenanceMode: false });
    expect(await isShutDown(T0 + SHUTDOWN_CACHE_MS)).toBe(false);
    expect(mocks.settings).toHaveBeenCalledTimes(2);
  });

  it("a missing row is not shut down", async () => {
    mocks.settings.mockResolvedValue(null);
    expect(await isShutDown(T0)).toBe(false);
  });

  it("a failed read keeps the last value and never throws", async () => {
    mocks.settings.mockResolvedValueOnce({ maintenanceMode: true });
    expect(await isShutDown(T0)).toBe(true);
    mocks.settings.mockRejectedValueOnce(new Error("pooler down"));
    expect(await isShutDown(T0 + SHUTDOWN_CACHE_MS)).toBe(true);
  });

  it("a failed first read is false", async () => {
    mocks.settings.mockRejectedValueOnce(new Error("pooler down"));
    expect(await isShutDown(T0)).toBe(false);
  });

  it("isShutOut spares a full admin without reading the flag, and only a full admin", async () => {
    mocks.settings.mockResolvedValue({ maintenanceMode: true });
    expect(await isShutOut("ADMIN")).toBe(false);
    expect(mocks.settings).not.toHaveBeenCalled();
    expect(await isShutOut("USER")).toBe(true);
    expect(await isShutOut(undefined)).toBe(true);
  });
});

describe("requireSession while shut down", () => {
  it("answers 503 'Ripple has shut down' when there is no session", async () => {
    mocks.settings.mockResolvedValue({ maintenanceMode: true });
    mocks.getServerSession.mockResolvedValue(null);
    const { error } = await requireSession();
    expect(error?.status).toBe(503);
    expect(await error?.json()).toEqual({ error: SHUTDOWN_MESSAGE });
  });

  it("keeps the 401 while Ripple runs", async () => {
    mocks.settings.mockResolvedValue({ maintenanceMode: false });
    mocks.getServerSession.mockResolvedValue(null);
    expect((await requireSession()).error?.status).toBe(401);
  });

  it("an admin session still passes", async () => {
    mocks.settings.mockResolvedValue({ maintenanceMode: true });
    mocks.getServerSession.mockResolvedValue({ user: { id: "admin-1", adminRole: "ADMIN" } });
    const r = await requireSession();
    expect(r.error).toBeNull();
    expect(r.userId).toBe("admin-1");
  });
});

describe("MCP bearer tokens while shut down", () => {
  const req = () =>
    new Request("https://www.rippleugc.com/api/mcp", {
      method: "POST",
      headers: { authorization: "Bearer tok", origin: "https://claude.ai" },
    });
  const verified = (adminRole: string) => ({
    user: { id: "u1", adminRole },
    grant: { id: "g1", clientKind: "CLAUDE", scopes: ["ripple:read"] },
  });

  beforeEach(() => {
    mocks.settings.mockResolvedValue({ maintenanceMode: true });
    mocks.buildActorSession.mockResolvedValue({ user: { id: "u1" } });
  });

  it("refuses a non-admin token with 503", async () => {
    mocks.verifyAccessToken.mockResolvedValue(verified("USER"));
    const res = (await authenticateMcpRequest(req())) as Response;
    expect(res.status).toBe(503);
    expect(mocks.buildActorSession).not.toHaveBeenCalled();
  });

  it("lets a full admin's token through", async () => {
    mocks.verifyAccessToken.mockResolvedValue(verified("ADMIN"));
    expect(await authenticateMcpRequest(req())).toHaveProperty("userId", "u1");
  });
});

describe("Portfolio Maker magic link", () => {
  it("is refused while shut down, without a lookup; works while Ripple runs", async () => {
    const raw = generateRawToken();
    mocks.magicLink.mockResolvedValue({
      id: "l1",
      portfolioId: "p1",
      email: "c@example.com",
      purpose: "MANAGE",
      expiresAt: new Date(Date.now() + 60_000),
      tokenHash: hashToken(raw),
    });
    mocks.settings.mockResolvedValue({ maintenanceMode: true });
    expect(await verifyMagicLink(raw)).toBeNull();
    expect(mocks.magicLink).not.toHaveBeenCalled();

    resetShutdownCache();
    mocks.settings.mockResolvedValue({ maintenanceMode: false });
    expect(await verifyMagicLink(raw)).toMatchObject({ portfolioId: "p1", purpose: "MANAGE" });
  });
});
