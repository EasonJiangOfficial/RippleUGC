/**
 * lib/admin/settings-permissions.ts — PER-FIELD PERMISSIONS FOR SITE SETTINGS.
 *
 * Owner (2026-08-27): *"theres way more settings in admin pannel that need to
 * be accounted for, these partner admin accounts need to have toggles and
 * management for all admin pages and toggles"*.
 *
 * ═══ WHY THIS CANNOT BE ROUTE-LEVEL ════════════════════════════════════════
 * The Settings tab is ONE route with ONE save. "Save settings" PATCHes the
 * WHOLE hydrated form back verbatim, every field, whether or not the admin
 * touched it. So a single grant on `PATCH /api/admin/settings` would be a
 * grant on all ~26 settings at once — including `wiseAllSendsEnabled`, the
 * global emergency stop on every Wise money transfer.
 *
 * ═══ STRIP, DO NOT REJECT ══════════════════════════════════════════════════
 * Because the client sends the whole form, refusing the request when it
 * contains one unpermitted key would make the tab unusable for every scoped
 * admin. So the server DELETES the keys the caller may not write and reports
 * them back as `droppedKeys`. The UI toasts them: a SILENT partial save is how
 * an operator ends up believing a payout rail is off when it is not.
 *
 * ═══ FOUR TRAPS THIS MUST NOT WALK INTO ════════════════════════════════════
 * 1. STRIP BEFORE ZOD AND BEFORE NORMALISATION. `wisePayoutsEnabled` is a
 *    legacy alias normalised to `wiseAutoBatchEnabled` inside the handler; a
 *    check keyed only on the canonical name is bypassable by sending the
 *    legacy one. Both names are mapped here, and stripping runs on the RAW
 *    body.
 * 2. ONE CONTROL, THREE COLUMNS. `refreshOrchestratorHour` is mirrored into
 *    `inspirationRefreshHour` and `autoRefreshHour`. All three carry the same
 *    grant, so a scoped admin never gets a partial write.
 * 3. `null` MUST ROUND-TRIP for the four nullable fields. Stripping REMOVES a
 *    key; it must never turn absent into null or null into absent.
 * 4. THE ROADMAP BLOB RIDES THIS ROUTE with its own optimistic-concurrency
 *    handshake. It carries `page:creator-roadmap`, not a settings grant, and
 *    its baseline key is stripped with it so the 400/409 path stays coherent.
 */

// ponytail: the Settings TAB still renders every group to a scoped admin; the
// server strips what they may not write and the panel toasts `droppedKeys`, so
// nothing saves silently. Hide the groups per grant if partners start filing
// "the toggle did nothing" — it needs a `can(grant)` prop threaded through all
// 14 SettingsGroup call sites in AdminSettingsTab.tsx.
import type { AdminGrant } from "@/lib/admin/surfaces";

/**
 * Every key `patchSchema` accepts, plus the raw-body-only
 * `creatorRoadmapOverridesBaseline`. `null` means FULL ADMIN ONLY.
 *
 * A guard test derives the key set from the zod schema itself, so a new
 * setting is a red test until it is classified here.
 */
export const SETTINGS_FIELD_GRANT: Record<string, AdminGrant | null> = {
  // ── TIER 2: cost / load / quota. Reasonable to delegate. ──────────────────
  maxFreeRefreshes: "settings.ops",
  maxProRefreshes: "settings.ops",
  maxMaxRefreshes: "settings.ops",
  inspirationAutoRefresh: "settings.ops",
  inspirationMaxScrapePerRun: "settings.ops",
  autoRefreshEnabled: "settings.ops",
  // One control, three columns — gate the SET, not the name.
  refreshOrchestratorHour: "settings.ops",
  inspirationRefreshHour: "settings.ops",
  autoRefreshHour: "settings.ops",

  // ── TIER 0: money moves or stops. ────────────────────────────────────────
  viewFreezeDays: "settings.payouts", // views drive CPM pay
  cyclePayoutMode: "settings.payouts",
  maturityWindowDays: "settings.payouts",
  brandSeatPriceUsd: "settings.payouts", // real charge, real money
  stripeConnectEnabled: "settings.payouts",
  wiseAutoBatchEnabled: "settings.payouts",
  wisePayoutsEnabled: "settings.payouts", // LEGACY ALIAS — gated at the raw key
  wiseAllSendsEnabled: "settings.payouts", // global Wise emergency stop
  paypalAllSendsEnabled: "settings.payouts", // global PayPal emergency stop
  payoutLaunchAllowlist: "settings.payouts",

  // ── TIER 1: security / outbound reach / global feature. ──────────────────
  opsAlertEmails: "settings.security", // blinds ops AND exfiltrates
  partnerCallBookingUrl: "settings.security", // creators hand over accounts here
  brandCalendlyUrl: "settings.security", // public CTA, no protocol pin
  trendingDropsEnabled: "settings.security", // posts into third-party Discords

  // ── A DIFFERENT TAB entirely, riding this route. ─────────────────────────
  creatorRoadmapOverrides: "page:creator-roadmap",
  creatorRoadmapOverridesBaseline: "page:creator-roadmap",

  // ── FULL ADMIN ONLY — dead or misleading, so nobody is delegated them. ───
  // `maintenanceMode` reads as a posting kill switch and is not one (nothing
  // consumes it; the real pause is the POSTING_PAUSED env var). A scoped admin
  // must never be able to flip it and believe posting stopped.
  maintenanceMode: null,
  prePostScrollMin: null, // dead column, zero readers
  postPostScrollMin: null, // dead column, zero readers
};

/**
 * Delete every key `grants` may not write, IN PLACE, and return their names.
 *
 * `grants === null` means a FULL admin: nothing is stripped and the body is
 * byte-for-byte what it was before this feature existed.
 *
 * An UNKNOWN key is left alone — zod's unknown-key stripping is what removes
 * it, and pretending to have "dropped" it would be a lie in `droppedKeys`.
 */
export function stripUnpermittedSettings(
  body: Record<string, unknown>,
  grants: readonly AdminGrant[] | null,
): string[] {
  if (grants === null) return [];
  const dropped: string[] = [];
  for (const key of Object.keys(body)) {
    if (!Object.prototype.hasOwnProperty.call(SETTINGS_FIELD_GRANT, key)) continue;
    const need = SETTINGS_FIELD_GRANT[key];
    if (need !== null && grants.includes(need)) continue;
    delete body[key];
    dropped.push(key);
  }
  return dropped;
}
