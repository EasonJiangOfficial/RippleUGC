/**
 * GET /api/admin/discord-health — the admin-only, READ-ONLY health surface.
 *
 * Two things are load-bearing here and are asserted rather than assumed:
 *   1. it is behind requireAdmin(), and
 *   2. there is NO mutating export. This route reads a live guild; a POST or
 *      PATCH on it would be one misclick from a permission incident, and the
 *      whole reason the panel is safe to hit is that it cannot change anything.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const requireAdmin = vi.fn();
vi.mock("@/lib/admin-auth", () => ({ requireAdmin: () => requireAdmin() }));

const runDiscordHealthChecks = vi.fn();
vi.mock("@/lib/discord/health", () => ({
  runDiscordHealthChecks: () => runDiscordHealthChecks(),
}));

import * as route from "@/app/api/admin/discord-health/route";

const REPORT = {
  checkedAt: "2026-08-15T02:00:00.000Z",
  environment: "test",
  rateLimited: false,
  checks: [{ id: "bot-token", label: "Bot token valid", state: "pass", detail: "ok" }],
  envVars: [{ name: "DISCORD_BOT_TOKEN", set: true }],
};

beforeEach(() => {
  vi.clearAllMocks();
  requireAdmin.mockResolvedValue({ error: null });
  runDiscordHealthChecks.mockResolvedValue(REPORT);
});

describe("GET /api/admin/discord-health", () => {
  it("returns the report for an admin", async () => {
    const res = await route.GET();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual(REPORT);
  });

  it("refuses a non-admin and never runs a single Discord call", async () => {
    requireAdmin.mockResolvedValue({
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });

    const res = await route.GET();

    expect(res.status).toBe(403);
    expect(runDiscordHealthChecks).not.toHaveBeenCalled();
  });

  it("exports NO mutating handler", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(route, `${method} must not exist on a read-only route`).not.toHaveProperty(
        method,
      );
    }
  });

  it("is never cached: a stale answer about a live guild is worse than none", () => {
    expect(route.dynamic).toBe("force-dynamic");
  });
});
