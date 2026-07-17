/**
 * Tests for PATCH/GET /api/admin/settings — focused on the ops-alert recipients
 * control (task #183):
 *   - non-admin can NOT read or edit settings (401/403, no DB write)
 *   - an admin can persist a comma-separated recipient list
 *   - an admin can clear it (empty string) to restore env/admin fallback
 *   - an invalid email in the list is rejected with 400 (no DB write)
 *   - ADVERSARIAL: header-injection (CR/LF), angle brackets, semicolons,
 *     zero-width unicode, and whitespace-only inputs can never be stored;
 *     values are canonicalized (trim/lowercase/de-dupe) on write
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
    const res = await PATCH(patchReq({ opsAlertEmails: "attacker@evil.com" }), undefined);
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
  it("admin persists a comma-separated recipient list (stored canonicalized)", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({ opsAlertEmails: "you@x.com, oncall@x.com" }),
      undefined,
    );
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0].update.opsAlertEmails).toBe(
      "you@x.com, oncall@x.com",
    );
    // Cache invalidated so the change takes effect immediately.
    expect(siteSettingsMock.invalidateSettingsCache).toHaveBeenCalledTimes(1);
    const json = await res.json();
    expect(json.opsAlertEmails).toBe("you@x.com, oncall@x.com");
  });

  it("canonicalizes on write: trims, lowercases, de-dupes, normalizes separators", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({ opsAlertEmails: "  You@X.com ,you@x.com,, ONCALL@x.com  " }),
      undefined,
    );
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.opsAlertEmails).toBe(
      "you@x.com, oncall@x.com",
    );
  });

  it("admin can CLEAR the override with '' (restores env/admin fallback)", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ opsAlertEmails: "" }), undefined);
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0].update.opsAlertEmails).toBe("");
  });

  it("rejects an invalid email in the list → 400, no DB write", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({ opsAlertEmails: "you@x.com, notanemail" }),
      undefined,
    );
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
    const json = await res.json();
    expect(json.error.opsAlertEmails).toBeTruthy();
  });

  it("whitespace-only value canonicalizes to '' (clears, never stored ambiguous)", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ opsAlertEmails: "   \t " }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.opsAlertEmails).toBe("");
  });

  it("null clears the override", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ opsAlertEmails: null }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.opsAlertEmails).toBeNull();
  });

  // These addresses flow into provider `to:` fields for emails carrying
  // sensitive operational detail — every delimiter/control/space trick must
  // be a hard 400, never stored.
  it.each([
    ["CR/LF header injection", "a@x.com\r\nbcc: evil@e.com"],
    ["encoded newline entry", "a@x.com, b@x.com\nevil@e.com"],
    ["angle-bracket display form", "Ops <a@x.com>"],
    ["angle brackets in local part", "a<evil>@x.com"],
    ["semicolon smuggling a second host", "a@x.com;evil.com"],
    ["semicolon as extra recipient delimiter", "a@x.com;evil@e.com"],
    ["zero-width space inside", "a@x\u200b.com"],
    ["zero-width joiner inside", "a@x\u200d.com"],
    ["BOM prefix on token", "\ufeffa@x.com"],
    ["null byte suffix", "a@x.com\u0000"],
    ["tab between local and domain", "a@\tx.com"],
    ["space inside local part", "a b@x.com"],
    ["double @", "a@@x.com"],
    ["missing TLD", "a@x"],
    ["trailing dot domain", "a@x.com."],
    ["leading dash domain label", "a@-x.com"],
  ])("rejects %s → 400, no DB write", async (_name, value) => {
    asAdmin();
    const res = await PATCH(patchReq({ opsAlertEmails: value }), undefined);
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("does not touch opsAlertEmails when the field is omitted", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ maxFreeRefreshes: 2 }), undefined);
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    // Field absent from the update payload → stored value is left untouched.
    expect("opsAlertEmails" in upsert.mock.calls[0][0].update).toBe(false);
    expect(upsert.mock.calls[0][0].update.maxFreeRefreshes).toBe(2);
  });
});

describe("PATCH /api/admin/settings — stripeConnectEnabled toggle", () => {
  it("admin sets the toggle OFF → persisted false AND cache invalidated", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({ stripeConnectEnabled: false }),
      undefined,
    );
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0].update.stripeConnectEnabled).toBe(false);
    // Both branches of the upsert carry the field.
    expect(upsert.mock.calls[0][0].create.stripeConnectEnabled).toBe(false);
    // The web-process cache is cleared so this request's process reflects it.
    expect(siteSettingsMock.invalidateSettingsCache).toHaveBeenCalledTimes(1);
  });

  it("admin sets the toggle ON → persisted true", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({ stripeConnectEnabled: true }),
      undefined,
    );
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.stripeConnectEnabled).toBe(true);
  });

  it("non-admin can NOT flip the toggle → 403, no DB write", async () => {
    asNonAdmin();
    const res = await PATCH(
      patchReq({ stripeConnectEnabled: false }),
      undefined,
    );
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
    expect(siteSettingsMock.invalidateSettingsCache).not.toHaveBeenCalled();
  });

  it("rejects a non-boolean toggle value → 400, no DB write", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({ stripeConnectEnabled: "yes" }),
      undefined,
    );
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("leaves the toggle untouched when the field is omitted", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ maxFreeRefreshes: 3 }), undefined);
    expect(res.status).toBe(200);
    expect("stripeConnectEnabled" in upsert.mock.calls[0][0].update).toBe(false);
  });
});

// Codex G2(F7): the Wise kill switch must round-trip through the PATCH schema — it
// was previously ABSENT from the schema, so zod silently STRIPPED it and the toggle
// never persisted. These lock in that it is a real, admin-only, persisted boolean.
describe("PATCH /api/admin/settings — wisePayoutsEnabled toggle (Wise kill switch)", () => {
  it("admin sets Wise payouts OFF → persisted false on BOTH branches + cache invalidated", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ wisePayoutsEnabled: false }), undefined);
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    // The key is no longer stripped — it reaches both upsert branches.
    expect(upsert.mock.calls[0][0].update.wisePayoutsEnabled).toBe(false);
    expect(upsert.mock.calls[0][0].create.wisePayoutsEnabled).toBe(false);
    expect(siteSettingsMock.invalidateSettingsCache).toHaveBeenCalledTimes(1);
    const json = await res.json();
    expect(json.wisePayoutsEnabled).toBe(false);
  });

  it("admin sets Wise payouts ON → persisted true", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ wisePayoutsEnabled: true }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.wisePayoutsEnabled).toBe(true);
  });

  it("is INDEPENDENT of stripeConnectEnabled — both persist together", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({ wisePayoutsEnabled: false, stripeConnectEnabled: true }),
      undefined,
    );
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.wisePayoutsEnabled).toBe(false);
    expect(upsert.mock.calls[0][0].update.stripeConnectEnabled).toBe(true);
  });

  it("non-admin can NOT flip the Wise switch → 403, no DB write", async () => {
    asNonAdmin();
    const res = await PATCH(patchReq({ wisePayoutsEnabled: false }), undefined);
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("rejects a non-boolean Wise switch value → 400, no DB write", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ wisePayoutsEnabled: "off" }), undefined);
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("unknown-key stripping no longer applies to wisePayoutsEnabled (it survives PATCH)", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ wisePayoutsEnabled: false }), undefined);
    expect(res.status).toBe(200);
    // If the key were still stripped it would be absent from the update payload.
    expect("wisePayoutsEnabled" in upsert.mock.calls[0][0].update).toBe(true);
  });

  it("leaves the Wise switch untouched when the field is omitted", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ maxFreeRefreshes: 3 }), undefined);
    expect(res.status).toBe(200);
    expect("wisePayoutsEnabled" in upsert.mock.calls[0][0].update).toBe(false);
  });
});
