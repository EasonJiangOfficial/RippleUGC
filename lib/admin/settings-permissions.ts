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
  // The Swello kill switch. TIER 1, not TIER 0, and the line is deliberate:
  // `settings.payouts` is the CREATOR-MONEY tier (what Ripple pays out, and the
  // rails it pays on), and Swello moves none of it. What it does do is publish a
  // creator's video to a third party on their behalf and debit their credits for
  // it — the same shape as `trendingDropsEnabled` one line up, outbound reach
  // with a real-world effect, so it files with that one. A `settings.payouts`
  // holder gaining the ability to start a partner integration would be a wider
  // grant than the name promises, in both directions.
  swelloEnabled: "settings.security",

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
 * READ-SIDE TWIN OF `stripUnpermittedSettings`, over the SAME map.
 *
 * The GET on this route is any-of `["page:settings", "page:creator-roadmap"]`
 * and used to return the whole SiteSettings row unfiltered — so the shipped
 * "Content" preset, whose only settings-shaped grant is `page:creator-roadmap`,
 * could read `opsAlertEmails` (who gets told when the platform breaks),
 * `payoutLaunchAllowlist`, `brandSeatPriceUsd`, `partnerCallBookingUrl` and
 * `brandCalendlyUrl`. The write path stripped those correctly; the read path
 * handed them over. Per-field permissions that only bind on write are not
 * per-field permissions.
 *
 * Returns a NEW object — the GET builds its own response body, and mutating
 * `getSiteSettings()`'s value in place would poison its 30s cache.
 *
 * Same key policy as the write side, deliberately: a key that is NOT in
 * `SETTINGS_FIELD_GRANT` is passed through (`costOverrides`, `id`, timestamps),
 * and a guard test derives the classified key set from the zod schema so a new
 * setting is red until it is classified. `null` means full admin only.
 */
export function filterUnreadableSettings<T extends Record<string, unknown>>(
  row: T,
  grants: readonly AdminGrant[] | null,
): Partial<T> {
  if (grants === null) return row;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (Object.prototype.hasOwnProperty.call(SETTINGS_FIELD_GRANT, key)) {
      const need = SETTINGS_FIELD_GRANT[key];
      if (need === null || !grants.includes(need)) continue;
    }
    out[key] = value;
  }
  return out as Partial<T>;
}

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
