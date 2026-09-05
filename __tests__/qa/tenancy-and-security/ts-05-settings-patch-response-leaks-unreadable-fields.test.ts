/**
 * tenancy-and-security-05 — PATCH /api/admin/settings returns, to a scoped
 * admin, every field its own GET deliberately hides from them.
 *
 * lib/admin/settings-permissions.ts:99-108 states the rule: "per-field
 * permissions that only bind on WRITE are not per-field permissions;
 * `filterUnreadableSettings` (:118) is the read-side twin over the same map."
 * GET applies that twin (app/api/admin/settings/route.ts:239). PATCH does not —
 * it returns `{ ...updated, brandSeatPriceUsd, droppedKeys }` raw.
 *
 * The WRITE side is correct: the strip works and `droppedKeys` names what was
 * refused. The RESPONSE is the hole.
 *
 * Measured on lane `tenancy_and_security` (WORKER_ROLES none) as
 * qa-ts-scoped-settings-ops (grants ["page:settings","settings.ops"]):
 *   PATCH {"wiseAllSendsEnabled":true,"wisePayoutsEnabled":true,
 *          "opsAlertEmails":"pwn@evil.test","brandSeatPriceUsd":1,
 *          "inspirationRefreshHour":4}
 *     → 200, 30 keys, droppedKeys ["wiseAllSendsEnabled","wisePayoutsEnabled",
 *       "opsAlertEmails","brandSeatPriceUsd"], wiseAllSendsEnabled still false
 *   GET (same admin, same moment) → 12 keys
 *   Present ONLY in the PATCH response: prePostScrollMin, postPostScrollMin,
 *     viewFreezeDays, maintenanceMode, cyclePayoutMode, maturityWindowDays,
 *     stripeConnectEnabled, wiseAutoBatchEnabled, wiseAllSendsEnabled,
 *     paypalAllSendsEnabled, trendingDropsEnabled, payoutLaunchAllowlist,
 *     creatorRoadmapOverrides, brandSeatPriceUsd, brandCalendlyUrl,
 *     partnerCallBookingUrl, opsAlertEmails
 *   e.g. partnerCallBookingUrl = "https://calendar.app.google/qxYquvptmbEYugkJA"
 *        (a `settings.security` field: "creators hand over accounts here").
 *
 * SOURCE guard — the PATCH response must pass through the same read-side twin.
 * RED at v2/qa HEAD.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const SRC = readFileSync(
  path.join(process.cwd(), "app/api/admin/settings/route.ts"),
  "utf8",
);
const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Every `return NextResponse.json(...)` that ships a settings row. */
function settingsReturns(): string[] {
  return CODE.split("return NextResponse.json(")
    .slice(1)
    .filter((chunk) => /brandSeatPriceUsd/.test(chunk.slice(0, 400)))
    .map((chunk) => chunk.slice(0, 400));
}

describe("tenancy-and-security-05: no settings row leaves this route unfiltered", () => {
  it("finds both the GET and the PATCH settings responses", () => {
    expect(settingsReturns().length).toBeGreaterThanOrEqual(2);
  });

  it("every settings response is wrapped in filterUnreadableSettings", () => {
    const unfiltered = settingsReturns().filter(
      (chunk) => !chunk.includes("filterUnreadableSettings"),
    );
    expect(unfiltered).toEqual([]);
  });
});
