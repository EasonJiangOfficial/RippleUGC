/**
 * Tests for PATCH/GET /api/admin/settings — focused on the ops-alert recipients
 * control (task #183):
 *   - non-admin can NOT read or edit settings (401/403, no DB write)
 *   - an admin can persist a comma-separated recipient list
 *   - an admin can clear it (empty string) to restore env/admin fallback
 *   - an invalid email in the list is rejected with 400 (no DB write)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// ─── Auth mock ────────────────────────────────────────────────────────────────
const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
}));

// ─── Site-settings mock (GET path) ────────────────────────────────────────────
const siteSettingsMock = vi.hoisted(() => ({
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: (...a: unknown[]) => siteSettingsMock.getSiteSettings(...a),
  invalidateSettingsCache: (...a: unknown[]) =>
    siteSettingsMock.invalidateSettingsCache(...a),
}));

// ─── Money mock (Decimal serialize) ───────────────────────────────────────────
vi.mock("@/lib/money", () => ({ toNum: (v: unknown) => Number(v) }));

// ─── Prisma mock ──────────────────────────────────────────────────────────────
const upsert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { siteSettings: { upsert } },
}));

import { PATCH, GET } from "../route";

const asAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: "admin-1",
    error: null,
  });

const asNonAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  });

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  adminAuthMock.requireAdmin.mockReset();
  siteSettingsMock.getSiteSettings.mockReset();
  siteSettingsMock.invalidateSettingsCache.mockReset();
  upsert.mockReset();
  // Echo the applied update back on top of a realistic stored row.
  upsert.mockImplementation(async (args: { update: Record<string, unknown> }) => ({
    id: "default",
    brandSeatPriceUsd: 49,
    opsAlertEmails: null,
    ...args.update,
  }));
});

describe("PATCH /api/admin/settings — auth (admin-only mutation)", () => {
  it("non-admin can NOT edit recipients → 403, no DB write", async () => {
    asNonAdmin();
    const res = await PATCH(patchReq({ opsAlertEmails: "attacker@evil.com" }));
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/settings — auth", () => {
  it("non-admin can NOT read settings → 403", async () => {
    asNonAdmin();
    const res = await GET(
      new NextRequest("http://localhost/api/admin/settings"),
    );
    expect(res.status).toBe(403);
    expect(siteSettingsMock.getSiteSettings).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/admin/settings — ops-alert recipients", () => {
  it("admin persists a comma-separated recipient list (stored raw)", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({ opsAlertEmails: "you@x.com, oncall@x.com" }),
    );
    expect(res.status).toBe(200);
    // Persisted verbatim — normalisation happens at read time in adminRecipients.
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0].update.opsAlertEmails).toBe(
      "you@x.com, oncall@x.com",
    );
    // Cache invalidated so the change takes effect immediately.
    expect(siteSettingsMock.invalidateSettingsCache).toHaveBeenCalledTimes(1);
    const json = await res.json();
    expect(json.opsAlertEmails).toBe("you@x.com, oncall@x.com");
  });

  it("admin can CLEAR the override with '' (restores env/admin fallback)", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ opsAlertEmails: "" }));
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0].update.opsAlertEmails).toBe("");
  });

  it("rejects an invalid email in the list → 400, no DB write", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({ opsAlertEmails: "you@x.com, notanemail" }),
    );
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
    const json = await res.json();
    expect(json.error.opsAlertEmails).toBeTruthy();
  });

  it("does not touch opsAlertEmails when the field is omitted", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ maxFreeRefreshes: 2 }));
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    // Field absent from the update payload → stored value is left untouched.
    expect("opsAlertEmails" in upsert.mock.calls[0][0].update).toBe(false);
    expect(upsert.mock.calls[0][0].update.maxFreeRefreshes).toBe(2);
  });
});
