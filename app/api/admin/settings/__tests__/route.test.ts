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
  /**
   * Owner 2026-08-27 ("pages as a higher level thing"): a shared admin route
   * now asks for ANY of several grants, and the settings handler resolves the
   * caller's grants once to decide which FIELDS it may write. Both route
   * through the same pass/fail decision this file already makes, so every
   * assertion below is unchanged — this is mock plumbing, not a relaxation.
   * `callerAdminGrants` → null means "full admin", i.e. nothing is stripped.
   */
  requireAdminAny: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
  callerAdminGrants: async () => null,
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

// Codex G2(F7) + wave-2.5 item 7: the automatic Wise switch must round-trip through the
// PATCH schema. Post Wise-launch RENAME the Prisma field is `wiseAutoBatchEnabled`
// (@map("wisePayoutsEnabled")); the legacy `wisePayoutsEnabled` KEY is still ACCEPTED but
// NORMALIZED to the canonical field (writing the legacy key straight to Prisma would be an
// unknown-argument error). These lock in that normalization + the new switches/allowlist.
describe("PATCH /api/admin/settings — legacy wisePayoutsEnabled alias → wiseAutoBatchEnabled", () => {
  it("legacy alias OFF is NORMALIZED to wiseAutoBatchEnabled on BOTH branches; the legacy key is NOT persisted", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ wisePayoutsEnabled: false }), undefined);
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    // Normalized to the canonical Prisma field on both upsert branches...
    expect(upsert.mock.calls[0][0].update.wiseAutoBatchEnabled).toBe(false);
    expect(upsert.mock.calls[0][0].create.wiseAutoBatchEnabled).toBe(false);
    // ...and the legacy key is NEVER written to Prisma (would be an unknown-arg error).
    expect("wisePayoutsEnabled" in upsert.mock.calls[0][0].update).toBe(false);
    expect(siteSettingsMock.invalidateSettingsCache).toHaveBeenCalledTimes(1);
  });

  it("legacy alias ON is normalized to wiseAutoBatchEnabled=true", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ wisePayoutsEnabled: true }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.wiseAutoBatchEnabled).toBe(true);
    expect("wisePayoutsEnabled" in upsert.mock.calls[0][0].update).toBe(false);
  });

  it("canonical wiseAutoBatchEnabled WINS when both keys are sent", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({ wisePayoutsEnabled: false, wiseAutoBatchEnabled: true }),
      undefined,
    );
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.wiseAutoBatchEnabled).toBe(true);
    expect("wisePayoutsEnabled" in upsert.mock.calls[0][0].update).toBe(false);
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

  it("leaves the Wise switch untouched when omitted (no canonical, no legacy key)", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ maxFreeRefreshes: 3 }), undefined);
    expect(res.status).toBe(200);
    expect("wiseAutoBatchEnabled" in upsert.mock.calls[0][0].update).toBe(false);
    expect("wisePayoutsEnabled" in upsert.mock.calls[0][0].update).toBe(false);
  });
});

// Wave-2.5 item 7 (spec 3.1): the emergency stop + the per-brand launch allowlist round-trip
// through the PATCH schema so an admin can actually operate the launch gate.
describe("PATCH /api/admin/settings — wiseAllSendsEnabled emergency stop + payoutLaunchAllowlist", () => {
  it("admin flips the emergency stop → persisted on both branches + cache invalidated", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ wiseAllSendsEnabled: true }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.wiseAllSendsEnabled).toBe(true);
    expect(upsert.mock.calls[0][0].create.wiseAllSendsEnabled).toBe(true);
    expect(siteSettingsMock.invalidateSettingsCache).toHaveBeenCalledTimes(1);
  });

  it("rejects a non-boolean emergency stop → 400, no DB write", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ wiseAllSendsEnabled: "yes" }), undefined);
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("persists the launch allowlist array, trimming + de-duping (order-stable)", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({ payoutLaunchAllowlist: [" brand-a ", "brand-b", "brand-a"] }),
      undefined,
    );
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.payoutLaunchAllowlist).toEqual([
      "brand-a",
      "brand-b",
    ]);
  });

  it("accepts an empty allowlist (fail-closed: nobody launched)", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ payoutLaunchAllowlist: [] }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.payoutLaunchAllowlist).toEqual([]);
  });

  it("rejects a non-array allowlist → 400, no DB write", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ payoutLaunchAllowlist: "brand-a" }), undefined);
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("non-admin can NOT edit the allowlist → 403, no DB write", async () => {
    asNonAdmin();
    const res = await PATCH(
      patchReq({ payoutLaunchAllowlist: ["attacker-brand"] }),
      undefined,
    );
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });
});

// The PayPal emergency stop — the admin toggle brief this test covers. The switch
// and the PATCH schema field already existed (added alongside the column); this
// pins that an admin can actually flip it, mirroring the wiseAllSendsEnabled
// coverage above so both kill switches are proven the same way.
describe("PATCH /api/admin/settings — paypalAllSendsEnabled emergency stop", () => {
  it("admin flips the emergency stop OFF → persisted on both branches + cache invalidated", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ paypalAllSendsEnabled: false }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.paypalAllSendsEnabled).toBe(false);
    expect(upsert.mock.calls[0][0].create.paypalAllSendsEnabled).toBe(false);
    expect(siteSettingsMock.invalidateSettingsCache).toHaveBeenCalledTimes(1);
    const json = await res.json();
    expect(json.paypalAllSendsEnabled).toBe(false);
  });

  it("admin flips the emergency stop back ON → persisted", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ paypalAllSendsEnabled: true }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.paypalAllSendsEnabled).toBe(true);
  });

  it("rejects a non-boolean emergency stop → 400, no DB write", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ paypalAllSendsEnabled: "off" }), undefined);
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("non-admin can NOT edit the PayPal emergency stop → 403, no DB write", async () => {
    asNonAdmin();
    const res = await PATCH(patchReq({ paypalAllSendsEnabled: false }), undefined);
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("leaves the PayPal switch untouched when omitted (can never clobber an engaged stop)", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ maxFreeRefreshes: 3 }), undefined);
    expect(res.status).toBe(200);
    expect("paypalAllSendsEnabled" in upsert.mock.calls[0][0].update).toBe(false);
  });
});

// Discord trending-drops PLATFORM kill switch (U6 of
// tmp/PLAN-discord-trending-drops.md, plan §7) — SiteSettings.trendingDropsEnabled,
// default OFF, fail-closed on an absent row (opposite posture from paypalAllSendsEnabled).
describe("PATCH /api/admin/settings — trendingDropsEnabled kill switch", () => {
  it("admin opts IN → persisted on both branches + cache invalidated", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ trendingDropsEnabled: true }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.trendingDropsEnabled).toBe(true);
    expect(upsert.mock.calls[0][0].create.trendingDropsEnabled).toBe(true);
    expect(siteSettingsMock.invalidateSettingsCache).toHaveBeenCalledTimes(1);
    const json = await res.json();
    expect(json.trendingDropsEnabled).toBe(true);
  });

  it("admin flips it back OFF → persisted", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ trendingDropsEnabled: false }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.trendingDropsEnabled).toBe(false);
  });

  it("rejects a non-boolean value → 400, no DB write", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ trendingDropsEnabled: "on" }), undefined);
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("non-admin can NOT edit it → 403, no DB write", async () => {
    asNonAdmin();
    const res = await PATCH(patchReq({ trendingDropsEnabled: true }), undefined);
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("leaves it untouched when omitted (can never silently switch itself on)", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ maxFreeRefreshes: 3 }), undefined);
    expect(res.status).toBe(200);
    expect("trendingDropsEnabled" in upsert.mock.calls[0][0].update).toBe(false);
  });
});

// Pay stack 3 (cycle payout maturity window): the "View tracking" settings group
// gained a platform-default toggle (cyclePayoutMode) + days input (maturityWindowDays)
// a campaign inherits when it has no override of its own (lib/pay-cycle-maturity.ts).
describe("PATCH /api/admin/settings — cyclePayoutMode + maturityWindowDays (pay stack 3 platform default)", () => {
  it("admin sets cyclePayoutMode to MATURITY_WINDOW → persisted, cache invalidated", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({ cyclePayoutMode: "MATURITY_WINDOW" }),
      undefined,
    );
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.cyclePayoutMode).toBe(
      "MATURITY_WINDOW",
    );
    expect(siteSettingsMock.invalidateSettingsCache).toHaveBeenCalledTimes(1);
  });

  it("admin sets cyclePayoutMode back to CYCLE_ONLY (turning the maturity window off platform-wide)", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ cyclePayoutMode: "CYCLE_ONLY" }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.cyclePayoutMode).toBe("CYCLE_ONLY");
  });

  it("rejects an unrecognized cyclePayoutMode value → 400, no DB write", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ cyclePayoutMode: "SOMETHING_ELSE" }), undefined);
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("non-admin can NOT change cyclePayoutMode → 403, no DB write", async () => {
    asNonAdmin();
    const res = await PATCH(patchReq({ cyclePayoutMode: "MATURITY_WINDOW" }), undefined);
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("admin sets maturityWindowDays to the owner-requested 14-day default explicitly", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ maturityWindowDays: 14 }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.maturityWindowDays).toBe(14);
  });

  it("rejects maturityWindowDays below 1 → 400, no DB write", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ maturityWindowDays: 0 }), undefined);
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("rejects maturityWindowDays above the 365 admin bound → 400, no DB write", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ maturityWindowDays: 366 }), undefined);
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("rejects a fractional maturityWindowDays → 400, no DB write", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ maturityWindowDays: 14.5 }), undefined);
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("non-admin can NOT change maturityWindowDays → 403, no DB write", async () => {
    asNonAdmin();
    const res = await PATCH(patchReq({ maturityWindowDays: 21 }), undefined);
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("leaves both fields untouched when omitted", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ maxFreeRefreshes: 2 }), undefined);
    expect(res.status).toBe(200);
    expect("cyclePayoutMode" in upsert.mock.calls[0][0].update).toBe(false);
    expect("maturityWindowDays" in upsert.mock.calls[0][0].update).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// REGRESSION (P0): the admin panel's "Save settings" button PATCHes the ENTIRE
// settings form (app/admin/page.tsx → JSON.stringify(settingsForm)), and that form
// is hydrated verbatim from GET /api/admin/settings. The GET returns
// `refreshOrchestratorHour: null` (its DB default), so the whole-form body carries
// that null. The PATCH schema declared it `.optional()` — which accepts `undefined`
// but REJECTS `null` — so the ENTIRE save 400'd and NOTHING persisted, including the
// Wise launch switches the owner was toggling. This is why flipping the switches and
// refreshing showed them OFF again (prod SiteSettings.updatedAt was frozen days before
// the wise_launch_gate migration — no successful full-form write had landed).
//
// These specs replay the EXACT full-form payload the UI sends. They must be GREEN:
// the save persists the Wise switches + allowlist, and a null refreshOrchestratorHour
// round-trips WITHOUT clobbering the NON-nullable legacy refresh-hour columns.
describe("PATCH /api/admin/settings — full settings-form save (the real 'Save settings' flow)", () => {
  // Mirrors the GET /api/admin/settings response shape that hydrates settingsForm
  // (SiteSettingsData + the raw columns the spread also emits: id, costOverrides,
  // updatedAt). brandSeatPriceUsd arrives pre-serialized as a number (toNum).
  function fullFormBody(
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      id: "default",
      prePostScrollMin: 5,
      postPostScrollMin: 5,
      maxFreeRefreshes: 1,
      maxProRefreshes: 3,
      maxMaxRefreshes: 5,
      viewFreezeDays: 30,
      // Pay stack 3 (cycle payout maturity window) fields the GET now also emits.
      cyclePayoutMode: "CYCLE_ONLY",
      maturityWindowDays: 14,
      maintenanceMode: false,
      stripeConnectEnabled: true,
      wiseAutoBatchEnabled: false,
      wiseAllSendsEnabled: false,
      payoutLaunchAllowlist: [],
      inspirationAutoRefresh: true,
      inspirationRefreshHour: 3,
      inspirationMaxScrapePerRun: 100,
      autoRefreshEnabled: true,
      autoRefreshHour: 6,
      // The DB default the GET emits — the exact value that broke the save.
      refreshOrchestratorHour: null,
      costOverrides: {},
      brandSeatPriceUsd: 49,
      brandCalendlyUrl: null,
      opsAlertEmails: null,
      updatedAt: "2026-07-18T07:20:33.088Z",
      ...overrides,
    };
  }

  it("saving the full form with BOTH Wise switches ON + an allowlist persists them (200, not 400)", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq(
        fullFormBody({
          wiseAutoBatchEnabled: true,
          wiseAllSendsEnabled: true,
          payoutLaunchAllowlist: ["brand_abc123"],
        }),
      ),
      undefined,
    );

    // Before the fix this was 400 (null refreshOrchestratorHour failed .optional()).
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);

    const update = upsert.mock.calls[0][0].update;
    expect(update.wiseAutoBatchEnabled).toBe(true);
    expect(update.wiseAllSendsEnabled).toBe(true);
    expect(update.payoutLaunchAllowlist).toEqual(["brand_abc123"]);
    // The legacy key is never persisted to Prisma (unknown-arg error post-rename).
    expect("wisePayoutsEnabled" in update).toBe(false);
    // Cache invalidated so the toggle takes effect immediately.
    expect(siteSettingsMock.invalidateSettingsCache).toHaveBeenCalledTimes(1);

    // The echoed row (what a subsequent GET reflects) shows the switches ON.
    const json = await res.json();
    expect(json.wiseAutoBatchEnabled).toBe(true);
    expect(json.wiseAllSendsEnabled).toBe(true);
    expect(json.payoutLaunchAllowlist).toEqual(["brand_abc123"]);
  });

  it("a null refreshOrchestratorHour round-trips WITHOUT nulling the non-nullable legacy hours", async () => {
    asAdmin();
    const res = await PATCH(patchReq(fullFormBody()), undefined);

    expect(res.status).toBe(200);
    const update = upsert.mock.calls[0][0].update;
    // Accepted and passed through (Int? column — null is a valid no-op value)...
    expect(update.refreshOrchestratorHour).toBeNull();
    // ...but the null MUST NOT be mirrored into the NON-nullable legacy columns
    // (that sync only runs for a concrete hour, never for null/undefined).
    expect(update.inspirationRefreshHour).toBe(3);
    expect(update.autoRefreshHour).toBe(6);
  });

  it("a concrete refreshOrchestratorHour still syncs the legacy hours (unchanged behavior)", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq(fullFormBody({ refreshOrchestratorHour: 9 })),
      undefined,
    );

    expect(res.status).toBe(200);
    const update = upsert.mock.calls[0][0].update;
    expect(update.refreshOrchestratorHour).toBe(9);
    expect(update.inspirationRefreshHour).toBe(9);
    expect(update.autoRefreshHour).toBe(9);
  });
});

describe("PATCH partnerCallBookingUrl — the creator partner-call link", () => {
  /**
   * A separate column from `brandCalendlyUrl` on purpose (different meeting,
   * different audience), and validated harder than it: the value is rendered
   * as an href a creator clicks, and `z.string().url()` alone happily accepts
   * `javascript:` — zod only asks whether `new URL()` parses.
   */
  it("accepts the owner's Google appointment schedule", async () => {
    asAdmin();
    const url = "https://calendar.app.google/qxYquvptmbEYugkJA";
    const res = await PATCH(patchReq({ partnerCallBookingUrl: url }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.partnerCallBookingUrl).toBe(url);
  });

  it("accepts null (the kill switch: the onboarding step then skips itself)", async () => {
    asAdmin();
    const res = await PATCH(patchReq({ partnerCallBookingUrl: null }), undefined);
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.partnerCallBookingUrl).toBeNull();
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
  ])("REJECTS %s with 400 and writes nothing", async (bad) => {
    asAdmin();
    const res = await PATCH(patchReq({ partnerCallBookingUrl: bad }), undefined);
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("rejects a non-URL string", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({ partnerCallBookingUrl: "book a call" }),
      undefined,
    );
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("does NOT touch brandCalendlyUrl (the two links are independent)", async () => {
    asAdmin();
    await PATCH(
      patchReq({ partnerCallBookingUrl: "https://calendly.com/ripple/partner" }),
      undefined,
    );
    expect("brandCalendlyUrl" in upsert.mock.calls[0][0].update).toBe(false);
  });

  it("a non-admin cannot set it", async () => {
    asNonAdmin();
    const res = await PATCH(
      patchReq({ partnerCallBookingUrl: "https://evil.test/book" }),
      undefined,
    );
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });
});
