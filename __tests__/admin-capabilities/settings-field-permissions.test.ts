/**
 * PER-FIELD PERMISSIONS ON THE SETTINGS SAVE.
 *
 * Owner (2026-08-27): *"theres way more settings in admin pannel that need to
 * be accounted for … toggles and management for all admin pages and toggles"*.
 *
 * The Settings tab is ONE route with ONE whole-form save, so a route-level
 * grant would be a grant on `wiseAllSendsEnabled` — the global emergency stop
 * on every Wise transfer — at the same time as the free-refresh cap.
 *
 * Four traps this must not walk into, one test each:
 *   · the legacy `wisePayoutsEnabled` alias must be gated at the RAW key,
 *     before normalisation, or it is a bypass straight to the Wise rail;
 *   · `refreshOrchestratorHour` mirrors into two more columns — gate the SET;
 *   · `null` must round-trip for the four nullable fields;
 *   · the creator-roadmap blob rides this route with its own baseline
 *     handshake and must not be dragged into a settings grant.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const adminAuthMock = vi.hoisted(() => ({
  requireAdminAny: vi.fn(),
  callerAdminGrants: vi.fn(),
}));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdminAny(...a),
  requireAdminAny: (...a: unknown[]) => adminAuthMock.requireAdminAny(...a),
  callerAdminGrants: () => adminAuthMock.callerAdminGrants(),
}));

const siteSettingsMock = vi.hoisted(() => ({
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: (...a: unknown[]) => siteSettingsMock.getSiteSettings(...a),
  invalidateSettingsCache: () => siteSettingsMock.invalidateSettingsCache(),
}));

const upsert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { siteSettings: { upsert } } }));

import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { PATCH } from "@/app/api/admin/settings/route";
import {
  SETTINGS_FIELD_GRANT,
  stripUnpermittedSettings,
} from "@/lib/admin/settings-permissions";
import type { AdminGrant } from "@/lib/admin/surfaces";

function req(body: unknown) {
  return new NextRequest("http://localhost/api/admin/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  adminAuthMock.requireAdminAny.mockResolvedValue({ userId: "a1", error: null });
  adminAuthMock.callerAdminGrants.mockResolvedValue(null); // full admin by default
  siteSettingsMock.getSiteSettings.mockResolvedValue({ creatorRoadmapOverrides: {} });
  upsert.mockImplementation(async ({ update }: { update: Record<string, unknown> }) => ({
    id: "default",
    brandSeatPriceUsd: 49,
    ...update,
  }));
});

/**
 * The keys `patchSchema` actually accepts, read off the schema DECLARATION.
 *
 * Source-parsed rather than imported because a Next `route.ts` may not carry a
 * named export that is not an HTTP verb — exporting the schema turns
 * `npx tsc --noEmit` red as soon as a dev server compiles the route
 * (app/__tests__/page-module-export-surface.test.ts). The property that matters
 * is unchanged: a field added to the schema and not classified is a red test.
 */
const SCHEMA_KEYS = (() => {
  const src = fs.readFileSync(
    path.join(process.cwd(), "app/api/admin/settings/route.ts"),
    "utf8",
  );
  const start = src.indexOf("const patchSchema = z.object({");
  expect(start, "patchSchema declaration moved or was renamed").toBeGreaterThan(-1);
  const body = src.slice(start, src.indexOf("\n});", start));
  // Top-level keys only: two-space indent inside the z.object literal.
  return [...body.matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*):/gm)].map((m) => m[1]);
})();

describe("the field map is TOTAL over the schema", () => {
  it("a NEW setting is a red test until it is classified", () => {
    const unclassified = SCHEMA_KEYS.filter(
      (k) => !Object.prototype.hasOwnProperty.call(SETTINGS_FIELD_GRANT, k),
    );
    expect(unclassified, "classify these in lib/admin/settings-permissions.ts").toEqual([]);
  });

  it("covers the raw-body-only roadmap baseline key too", () => {
    expect(SETTINGS_FIELD_GRANT.creatorRoadmapOverridesBaseline).toBe(
      "page:creator-roadmap",
    );
  });

  it("every payout switch, incl. the legacy alias, needs settings.payouts", () => {
    for (const k of [
      "stripeConnectEnabled",
      "wiseAutoBatchEnabled",
      "wisePayoutsEnabled",
      "wiseAllSendsEnabled",
      "paypalAllSendsEnabled",
      "payoutLaunchAllowlist",
      "brandSeatPriceUsd",
      "cyclePayoutMode",
      "maturityWindowDays",
      "viewFreezeDays",
    ]) {
      expect(SETTINGS_FIELD_GRANT[k], k).toBe("settings.payouts");
    }
  });

  // ⛳ NEW (2026-09-11). The Swello kill switch is TIER 1, not TIER 0, and the
  // line is worth pinning in both directions: `settings.payouts` is the
  // CREATOR-MONEY tier and Swello moves none of it, while what Swello DOES do —
  // publish a creator's video to a third party on their behalf and debit their
  // credits — is exactly the outbound-reach shape `trendingDropsEnabled`
  // carries. Filing it under payouts would widen that grant past its name.
  it("the Swello kill switch is settings.security, never settings.payouts", () => {
    expect(SETTINGS_FIELD_GRANT.swelloEnabled).toBe("settings.security");
    expect(SETTINGS_FIELD_GRANT.swelloEnabled).toBe(
      SETTINGS_FIELD_GRANT.trendingDropsEnabled,
    );
  });

  // ⛔ THE CREDENTIAL NEVER BECOMES A SETTING. `SWELLO_API_KEY` stays in the
  // environment: a secret must never live in a row this route reads back to an
  // admin client, and `filterUnreadableSettings` would happily return it.
  it("no Swello CREDENTIAL is an admin-writable setting", () => {
    for (const key of Object.keys(SETTINGS_FIELD_GRANT))
      expect(key.toLowerCase(), key).not.toMatch(/key|secret|token|password/);
    expect(SCHEMA_KEYS.filter((k) => /key|secret|token/i.test(k))).toEqual([]);
  });

  it("the dead / misleading columns are full-admin-only", () => {
    // maintenanceMode reads as a posting kill switch and is not one.
    for (const k of ["maintenanceMode", "prePostScrollMin", "postPostScrollMin"]) {
      expect(SETTINGS_FIELD_GRANT[k], k).toBeNull();
    }
  });
});

describe("stripUnpermittedSettings", () => {
  it("a FULL admin (null grants) is untouched", () => {
    const body = { wiseAllSendsEnabled: true, maintenanceMode: true, maxProRefreshes: 9 };
    expect(stripUnpermittedSettings(body, null)).toEqual([]);
    expect(body).toEqual({
      wiseAllSendsEnabled: true,
      maintenanceMode: true,
      maxProRefreshes: 9,
    });
  });

  it("leaves an UNKNOWN key alone — zod strips those, and droppedKeys must not lie", () => {
    const body = { totallyMadeUp: 1 };
    expect(stripUnpermittedSettings(body, [])).toEqual([]);
    expect(body).toEqual({ totallyMadeUp: 1 });
  });
});

describe("a scoped admin holding only settings.ops", () => {
  const OPS: AdminGrant[] = ["page:settings", "settings.ops"];

  it("writes the ops fields and NOTHING from the payout or security groups", async () => {
    adminAuthMock.callerAdminGrants.mockResolvedValue(OPS);
    const res = await PATCH(
      req({
        maxProRefreshes: 9,
        inspirationMaxScrapePerRun: 42,
        wiseAllSendsEnabled: true,
        paypalAllSendsEnabled: false,
        brandSeatPriceUsd: 4900,
        opsAlertEmails: "attacker@example.com",
        maintenanceMode: true,
      }),
    );
    expect(res.status).toBe(200);
    const data = upsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(data.maxProRefreshes).toBe(9);
    expect(data.inspirationMaxScrapePerRun).toBe(42);
    for (const forbidden of [
      "wiseAllSendsEnabled",
      "paypalAllSendsEnabled",
      "brandSeatPriceUsd",
      "opsAlertEmails",
      "maintenanceMode",
    ]) {
      expect(data, forbidden).not.toHaveProperty(forbidden);
    }
    const body = (await res.json()) as { droppedKeys: string[] };
    expect(body.droppedKeys.sort()).toEqual(
      [
        "brandSeatPriceUsd",
        "maintenanceMode",
        "opsAlertEmails",
        "paypalAllSendsEnabled",
        "wiseAllSendsEnabled",
      ].sort(),
    );
  });

  it("the LEGACY wisePayoutsEnabled alias is stripped BEFORE normalisation", async () => {
    adminAuthMock.callerAdminGrants.mockResolvedValue(OPS);
    const res = await PATCH(req({ wisePayoutsEnabled: true, maxFreeRefreshes: 2 }));
    expect(res.status).toBe(200);
    const data = upsert.mock.calls[0][0].update as Record<string, unknown>;
    // The bypass this test exists for: the alias must not reach the canonical
    // column by the back door.
    expect(data).not.toHaveProperty("wiseAutoBatchEnabled");
    expect(data).not.toHaveProperty("wisePayoutsEnabled");
    expect(data.maxFreeRefreshes).toBe(2);
  });

  it("writes all THREE mirrored hour columns, or none of them", async () => {
    adminAuthMock.callerAdminGrants.mockResolvedValue(OPS);
    await PATCH(req({ refreshOrchestratorHour: 4 }));
    const withOps = upsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(withOps.refreshOrchestratorHour).toBe(4);
    expect(withOps.inspirationRefreshHour).toBe(4);
    expect(withOps.autoRefreshHour).toBe(4);

    upsert.mockClear();
    adminAuthMock.callerAdminGrants.mockResolvedValue(["page:settings"] as AdminGrant[]);
    await PATCH(req({ refreshOrchestratorHour: 4 }));
    const without = upsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(without).not.toHaveProperty("refreshOrchestratorHour");
    expect(without).not.toHaveProperty("inspirationRefreshHour");
    expect(without).not.toHaveProperty("autoRefreshHour");
  });

  it("never 400s because of a dropped key — the whole form still saves", async () => {
    adminAuthMock.callerAdminGrants.mockResolvedValue(OPS);
    const res = await PATCH(req({ wiseAllSendsEnabled: true }));
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalled();
  });
});

describe("null round-trips on both paths", () => {
  const NULLABLE = [
    ["refreshOrchestratorHour", "settings.ops"],
    ["brandCalendlyUrl", "settings.security"],
    ["partnerCallBookingUrl", "settings.security"],
    ["opsAlertEmails", "settings.security"],
  ] as const;

  it.each(NULLABLE)("%s: a holder writes null, a non-holder has the key REMOVED", async (key, grant) => {
    adminAuthMock.callerAdminGrants.mockResolvedValue([
      "page:settings",
      grant,
    ] as AdminGrant[]);
    const okRes = await PATCH(req({ [key]: null }));
    expect(okRes.status).toBe(200);
    const kept = upsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(kept[key]).toBeNull();

    upsert.mockClear();
    adminAuthMock.callerAdminGrants.mockResolvedValue(["page:settings"] as AdminGrant[]);
    const denyRes = await PATCH(req({ [key]: null }));
    // Stripping REMOVES the key. It must never turn absent into null, or null
    // into a 400 — that is the wholesale-reject bug the `.nullish()` comments
    // in the route already document.
    expect(denyRes.status).toBe(200);
    const stripped = upsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(stripped).not.toHaveProperty(key);
  });
});

describe("the creator-roadmap blob does not ride a settings grant", () => {
  it("a settings-only admin cannot write it, and the baseline handshake is not tripped", async () => {
    adminAuthMock.callerAdminGrants.mockResolvedValue([
      "page:settings",
      "settings.ops",
      "settings.payouts",
      "settings.security",
    ] as AdminGrant[]);
    const res = await PATCH(
      req({
        creatorRoadmapOverrides: { steps: {} },
        creatorRoadmapOverridesBaseline: {},
        maxFreeRefreshes: 1,
      }),
    );
    expect(res.status).toBe(200);
    const data = upsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(data).not.toHaveProperty("creatorRoadmapOverrides");
    expect(data.maxFreeRefreshes).toBe(1);
  });

  it("a roadmap admin still gets the 400 when the baseline is missing", async () => {
    adminAuthMock.callerAdminGrants.mockResolvedValue([
      "page:creator-roadmap",
    ] as AdminGrant[]);
    const res = await PATCH(req({ creatorRoadmapOverrides: { steps: {} } }));
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("a roadmap admin with a MATCHING baseline writes the blob", async () => {
    adminAuthMock.callerAdminGrants.mockResolvedValue([
      "page:creator-roadmap",
    ] as AdminGrant[]);
    const res = await PATCH(
      req({ creatorRoadmapOverrides: {}, creatorRoadmapOverridesBaseline: {} }),
    );
    expect(res.status).toBe(200);
    const data = upsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(data).toHaveProperty("creatorRoadmapOverrides");
  });
});
