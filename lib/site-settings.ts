/**
 * Shared helper to fetch SiteSettings.
 *
 * K-5 (codex findings 4 + 7): this is a PURE READ — `findUnique` + in-memory
 * defaults, NEVER a write-capable `upsert`. Seeding the singleton row lazily on
 * read made the funding-preview GET a writer (a write on a read-only route) AND
 * forced a SECOND pooled connection inside the funding-locked Connect transfer tx
 * (`createTransfer → assertEnabled → getSiteSettings`), which self-blocks at
 * `connection_limit=1` and amplifies pool exhaustion under concurrent workers. The
 * `default` row is now seeded by migration (…_seed_site_settings_default) and by
 * the admin settings/costs `upsert` on first write; a read never creates it.
 */
import { prisma } from "@/lib/prisma";
import { Prisma, type SiteSettings } from "@prisma/client";

/**
 * The seeded partner-call booking link.
 *
 * Kept in lock-step with the schema `@default(...)` on
 * `SiteSettings.partnerCallBookingUrl` and with the migration's UPDATE; a test
 * pins all three against each other. This is a DEFAULT, not a constant the
 * product reads: every consumer goes through `getPartnerCallBookingUrl()`, so
 * the owner can repoint it from the admin panel without a deploy.
 *
 * The booking marker remains self-attested because Ripple does not consume a
 * booking webhook — see `User.partnerCallBookedAt`.
 */
export const DEFAULT_PARTNER_CALL_BOOKING_URL =
  "https://calendly.com/swello-ai/onboarding";

/**
 * Live `SiteSettings` is a singleton: `id TEXT PRIMARY KEY DEFAULT 'default'`.
 * `findUnique` is only valid against this unique field. The production
 * Auto View Refresh "Invalid prisma.siteSettings.findUnique() invocation"
 * banner is Prisma wrapping a connector error (Supavisor ECHECKOUTTIMEOUT
 * in transaction-mode pooler), not a wrong `where` shape.
 */
export const SITE_SETTINGS_ID = "default" as const;
export const SITE_SETTINGS_UNIQUE_WHERE = { id: SITE_SETTINGS_ID } as const;

/** Extra findUnique attempts for cron/jobs after a transient pooler failure. */
export const SITE_SETTINGS_JOB_RETRIES = 3;
export const SITE_SETTINGS_JOB_RETRY_DELAY_MS = 2_000;

let cached: SiteSettings | null = null;
let cachedAt = 0;
const CACHE_TTL_MS = 30_000; // 30 seconds

const TRANSIENT_PRISMA_CODES = new Set([
  "P1001",
  "P1002",
  "P1008",
  "P1017",
  "P2024",
]);

/**
 * True when `findUnique` threw because the pooler/connector could not serve
 * the query — never because the unique `where` is invalid, and never because
 * the singleton row is absent (that returns null). Must NOT be treated as
 * an absent row: fail-closed defaults would hide a brownout as "settings
 * loaded".
 */
export function isTransientSiteSettingsReadError(err: unknown): boolean {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  const errorCode =
    typeof err === "object" && err !== null && "errorCode" in err
      ? String((err as { errorCode?: unknown }).errorCode ?? "")
      : "";
  if (TRANSIENT_PRISMA_CODES.has(code) || TRANSIENT_PRISMA_CODES.has(errorCode)) {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err);
  return /ECHECKOUTTIMEOUT|unable to check out connection from the pool|Timed out fetching a new connection from the (connection )?pool|Error in connector/i.test(
    message,
  );
}

/**
 * In-memory mirror of the schema `@default(...)` for every column. This is what a
 * SEEDED `default` row looks like. Post Wise-launch the Wise switches default OFF
 * (fail-closed launch posture) — `stripeConnectEnabled` still defaults ON, but
 * `wiseAutoBatchEnabled`, `wiseAllSendsEnabled` default false and
 * `payoutLaunchAllowlist` defaults empty. It is NOT the value returned for a
 * genuinely absent row — see `absentRowFailClosedSettings` (L-2): a MISSING row
 * also fails the Stripe Connect money seam CLOSED. Never persisted; the
 * migration/admin-write path owns the real row.
 */
function defaultSiteSettings(): SiteSettings {
  return {
    id: SITE_SETTINGS_ID,
    prePostScrollMin: 5,
    postPostScrollMin: 5,
    maxFreeRefreshes: 1,
    maxProRefreshes: 3,
    maxMaxRefreshes: 5,
    viewFreezeDays: 14,
    maintenanceMode: false,
    stripeConnectEnabled: true,
    wiseAutoBatchEnabled: false,
    wiseAllSendsEnabled: false,
    // ⚠️ true, unlike every other payout switch here — this is the PayPal
    // emergency BRAKE, and PayPal sends are LIVE today. See the schema comment
    // and `getPayPalAllSendsEnabled`. Flipping this literal to false stops
    // PayPal payouts platform-wide, which is exactly the regression the owner
    // ruled out when they asked for a kill switch and not a launch gate.
    paypalAllSendsEnabled: true,
    // Platform kill switch for Discord trending-video drops (U6 owns the
    // getter; U1 owns this schema default). Mirrors the schema
    // `@default(false)` — off until an admin opts in (plan §1.2, §7).
    trendingDropsEnabled: false,
    // ⛳ The single Swello kill switch. Mirrors the schema `@default(false)`.
    // Swello is OFF in every environment today (the five SWELLO_*_ENABLED env
    // flags it replaces are unset everywhere), so false is the value that
    // changes nothing; an operator turns it on from the admin dashboard.
    swelloEnabled: false,
    payoutLaunchAllowlist: [],
    // Platform default for cycle payout maturity (pay stack 3) — CYCLE_ONLY
    // is the byte-identical-to-today behavior; new brand campaigns opt in
    // individually via lib/brand-campaign.ts, never through this platform
    // default (a money-behavior seam must never change silently).
    cyclePayoutMode: "CYCLE_ONLY",
    maturityWindowDays: 14,
    inspirationAutoRefresh: true,
    inspirationRefreshHour: 3,
    inspirationMaxScrapePerRun: 150,
    autoRefreshEnabled: true,
    autoRefreshHour: 6,
    refreshOrchestratorHour: null,
    costOverrides: {},
    // Mirrors the schema `@default("{}")`. EMPTY is the meaningful default, not
    // a placeholder: no overrides ⇒ the creator onboarding roadmap renders from
    // its code definition exactly as it did before the column existed. Seeding
    // today's copy in here would be the freeze this design exists to avoid.
    creatorRoadmapOverrides: {},
    brandSeatPriceUsd: new Prisma.Decimal(49),
    brandCalendlyUrl: null,
    // Mirrors the schema `@default(...)`. NOT null, unlike every other
    // optional string here: an absent partner-call booking URL makes the whole
    // onboarding gate skip itself (lib/creator/partner-call.ts), so defaulting
    // it to null would mean an unseeded database silently ships the feature
    // switched off. Seeded value = the Swello onboarding calendar.
    partnerCallBookingUrl: DEFAULT_PARTNER_CALL_BOOKING_URL,
    opsAlertEmails: null,
    updatedAt: new Date(),
  };
}

/**
 * L-2 (Lens-3 LOW#2): fail-CLOSED fallback for a genuinely ABSENT SiteSettings row.
 *
 * A missing `default` row means the seed migration (…_seed_site_settings_default)
 * has NOT applied yet — a fresh/unseeded DB, or a deploy-ordering window where the
 * worker reads settings before the migration runs. In that state the payout MONEY
 * seams must NEVER default ON: a missing settings row must never enable money
 * movement. So this overrides `stripeConnectEnabled`, `wiseAutoBatchEnabled` and
 * `wiseAllSendsEnabled` to FALSE (and the launch allowlist to empty) while leaving
 * every OTHER field at its schema default (a missing row still yields sane non-money
 * defaults — refresh caps, freeze window, seat price, etc.).
 *
 * This is reached ONLY when `findUnique` → null. When the row EXISTS (the normal,
 * seeded case) the row's real values win and this is never consulted.
 *
 * Post Wise-launch the Wise switches already default false in `defaultSiteSettings`
 * (fail-closed launch posture) and the allowlist defaults empty, so the only value
 * this still needs to flip is `stripeConnectEnabled` (schema default ON → OFF here).
 * The Wise overrides are kept explicit so the fail-closed intent is self-documenting.
 *
 * ⚠️ `paypalAllSendsEnabled` is DELIBERATELY NOT overridden to false here, and it is
 * the one payout switch that stays ALLOWING on an absent row. The rule this function
 * implements is "a missing settings row must never ENABLE money movement" — but
 * brand-credentialed PayPal sends are enabled TODAY, with no settings row required
 * and no column in existence. Forcing this to false would therefore not preserve
 * today's behaviour; it would CHANGE it, halting every PayPal payout on any DB where
 * the singleton has not been seeded (a fresh environment, or the window between an
 * app deploy and its migration). That is a self-inflicted outage, and it is precisely
 * the "do not block anything that works today" constraint the owner set when they
 * asked for a kill switch rather than a launch gate. Same reasoning as
 * lib/escrow/kill-switch.ts, where an absent row means NOT ENGAGED: a BRAKE that
 * engages itself when its own state is missing is a worse failure than one that
 * needs an operator to pull it.
 */
function absentRowFailClosedSettings(): SiteSettings {
  return {
    ...defaultSiteSettings(),
    stripeConnectEnabled: false,
    // Already false in `defaultSiteSettings`, repeated here so the fail-closed
    // intent is self-documenting alongside the payout switches: an unseeded row
    // must never put this process on a live partner integration that debits
    // credits and publishes a creator's video.
    swelloEnabled: false,
    wiseAutoBatchEnabled: false,
    wiseAllSendsEnabled: false,
    payoutLaunchAllowlist: [],
  };
}

/**
 * Returns the single SiteSettings row, or a fail-CLOSED fallback when it does not
 * exist yet (L-2: a missing row disables both payout money seams; all other fields
 * keep their schema default). Result is cached in-memory for 30 s to avoid hitting
 * the DB on every request; `{ fresh: true }` bypasses the cache (money kill-switch
 * freshness). NEVER writes — see the module doc comment.
 */
export async function getSiteSettings(opts?: {
  fresh?: boolean;
  /**
   * Extra attempts after a transient pooler/connector failure
   * (ECHECKOUTTIMEOUT, P2024, ...). Default 0 so request paths fail fast.
   * Cron/jobs pass {@link SITE_SETTINGS_JOB_RETRIES} so a 15s Supavisor
   * brownout does not skip the daily view sync. Exhausted retries still
   * THROW — never return fail-closed defaults for a thrown read.
   */
  retries?: number;
  /** Delay between retries. Tests pass 0. */
  retryDelayMs?: number;
}): Promise<SiteSettings> {
  if (!opts?.fresh && cached && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cached;
  }

  const extraAttempts = Math.max(0, opts?.retries ?? 0);
  const delayMs = opts?.retryDelayMs ?? SITE_SETTINGS_JOB_RETRY_DELAY_MS;

  let lastError: unknown;
  for (let attempt = 0; attempt <= extraAttempts; attempt++) {
    try {
      const row = await prisma.siteSettings.findUnique({
        where: SITE_SETTINGS_UNIQUE_WHERE,
      });
      // L-2: a genuinely absent row fails the payout money seams CLOSED (never ON).
      const settings = row ?? absentRowFailClosedSettings();

      cached = settings;
      cachedAt = Date.now();
      return settings;
    } catch (err) {
      lastError = err;
      if (attempt === extraAttempts || !isTransientSiteSettingsReadError(err)) {
        throw err;
      }
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

/**
 * Returns the master Stripe Connect payouts switch (`SiteSettings.stripeConnectEnabled`,
 * default ON). Replaces the legacy `STRIPE_CONNECT_ENABLED` env flag.
 *
 * ⚠️ KILL-SWITCH FRESHNESS: the worker runs in a SEPARATE process with its OWN
 * 30 s cache, and `invalidateSettingsCache()` only clears the web process that
 * handled the admin PATCH. For MONEY-MOVEMENT seams (the worker payout tick, the
 * Connect payouts worker's `enabled()` gate, and the cycle-close routing
 * decision) pass `{ fresh: true }` so toggling OFF halts payouts within one tick
 * instead of up to 30 s later. Non-money read seams (funding-source 404 probes,
 * roster chip, webhook dispatch) may use the cached read.
 */
export async function getStripeConnectEnabled(opts?: {
  fresh?: boolean;
}): Promise<boolean> {
  const settings = await getSiteSettings(opts);
  return settings.stripeConnectEnabled;
}

/**
 * Returns the AUTOMATIC Wise batch-payout switch (`SiteSettings.wiseAutoBatchEnabled`,
 * the @map of the legacy `wisePayoutsEnabled` column, default OFF post Wise-launch).
 * Gates ONLY the automatic batch lane — the manual Wise Pay Now path is gated by the
 * separate emergency stop `getWiseAllSendsEnabled`. INDEPENDENT of
 * `stripeConnectEnabled` — Wise pays creators from the brand's OWN Wise balance, a
 * separate rail, so the kill switches never gate each other.
 *
 * ⚠️ KILL-SWITCH FRESHNESS: same worker/web split-cache caveat as
 * `getStripeConnectEnabled` — the cycle-close routing decision is a MONEY seam, so
 * it passes `{ fresh: true }` to halt the Wise lane within one close instead of up
 * to 30 s later.
 */
export async function getWiseAutoBatchEnabled(opts?: {
  fresh?: boolean;
}): Promise<boolean> {
  const settings = await getSiteSettings(opts);
  return settings.wiseAutoBatchEnabled;
}

/**
 * @deprecated Renamed to `getWiseAutoBatchEnabled` (spec 3.1). Kept as a thin
 * delegating alias so call sites the integrator has not yet swapped keep compiling
 * against the same automatic-batch switch. Remove once all callers migrate.
 */
export async function getWisePayoutsEnabled(opts?: {
  fresh?: boolean;
}): Promise<boolean> {
  return getWiseAutoBatchEnabled(opts);
}

/**
 * Returns the GLOBAL Wise emergency-stop switch (`SiteSettings.wiseAllSendsEnabled`,
 * default OFF). When false, NO Wise money moves at all — this gates EVERY Wise send
 * including manual Pay Now, and is the FINAL gate checked immediately before transfer
 * create AND before funding (spec 3.1/§5).
 *
 * ⚠️ KILL-SWITCH FRESHNESS: this is the emergency stop, so every money seam MUST pass
 * `{ fresh: true }` — an operator flipping it OFF must halt sends within one tick, not
 * up to 30 s later. Distinct from `getWiseAutoBatchEnabled` (automatic lane only).
 */
export async function getWiseAllSendsEnabled(opts?: {
  fresh?: boolean;
}): Promise<boolean> {
  const settings = await getSiteSettings(opts);
  return settings.wiseAllSendsEnabled;
}

/**
 * Returns the GLOBAL PayPal emergency-stop switch
 * (`SiteSettings.paypalAllSendsEnabled`, **default ON**). When false, no
 * brand-credentialed PayPal payout may be dispatched.
 *
 * ⚠️ This is a KILL SWITCH, NOT a launch gate — the inverse posture of
 * `getWiseAllSendsEnabled`, and the difference is deliberate. PayPal payouts are
 * live and deliberately uncapped; this exists so an operator can STOP them within
 * one payment without a deploy, and its default must therefore be ALLOW. Nothing
 * that works today may be blocked by shipping it.
 *
 * `!== false` rather than a bare truthy read, on purpose: only an explicit stored
 * `false` — an operator pulling the brake — refuses. A row that predates the
 * column (a stale cached row, or a read that raced the migration) yields
 * `undefined` and is treated as ALLOW, matching the absent-row reasoning in
 * `absentRowFailClosedSettings` and lib/escrow/kill-switch.ts. A brake must be
 * PULLED to engage; it must never engage itself because its own state was
 * unavailable.
 *
 * Note this concerns a SUCCESSFUL read that produced no value. A read that THROWS
 * is a different case and fails CLOSED at both enforcement points: the
 * pre-dispatch gate propagates (no send), and the pre-send `beforeSend` hook in
 * lib/payout/paypal-payouts.ts treats a throw as `false`.
 *
 * ⚠️ KILL-SWITCH FRESHNESS: every money seam MUST pass `{ fresh: true }` — an
 * operator flipping it OFF must halt sends within one payment, not up to 30 s
 * later.
 */
export async function getPayPalAllSendsEnabled(opts?: {
  fresh?: boolean;
}): Promise<boolean> {
  const settings = await getSiteSettings(opts);
  return settings.paypalAllSendsEnabled !== false;
}

/**
 * Returns the Discord trending-drops PLATFORM kill switch
 * (`SiteSettings.trendingDropsEnabled`, default OFF). U6 of
 * tmp/PLAN-discord-trending-drops.md, plan §7.
 *
 * ⚠️ DELIBERATELY THE OPPOSITE POSTURE from the Wise/PayPal payout
 * switches: this FAILS CLOSED (`false`) on an absent SiteSettings row —
 * `absentRowFailClosedSettings` doesn't need to override it because
 * `defaultSiteSettings()` already seeds `trendingDropsEnabled: false`, so
 * "row missing" and "row present but never opted in" read identically.
 * That is the correct inversion of `getPayPalAllSendsEnabled`'s fail-OPEN
 * reasoning: skipping one trending-video drop costs nothing, so the safe
 * direction is closed, not open — same reasoning as
 * `getWiseAllSendsEnabled`'s fail-closed default, just for a content feed
 * instead of money.
 *
 * ⚠️ KILL-SWITCH FRESHNESS: callers MUST pass `{ fresh: true }` at the
 * point of send (the first statement of each delivery job), not once per
 * sweep — an operator flipping this off must stop posting within one
 * video, not up to 30s later (plan §7).
 */
export async function getTrendingDropsEnabled(opts?: {
  fresh?: boolean;
}): Promise<boolean> {
  const settings = await getSiteSettings(opts);
  return settings.trendingDropsEnabled;
}

/**
 * ⛳ THE SINGLE SWELLO KILL SWITCH (`SiteSettings.swelloEnabled`, default OFF).
 *
 * Replaces the legacy `SWELLO_SCHEDULE_DISPATCH_ENABLED`,
 * `SWELLO_ACCOUNT_SYNC_ENABLED`, `SWELLO_RECEIPT_RECONCILIATION_ENABLED`,
 * `SWELLO_STATUS_SYNC_ENABLED` and `SWELLO_METRICS_SYNC_ENABLED` env flags —
 * all five of them, with one value. Owner 2026-09-11: *"have a kill switch on
 * admin dashboard not set as an env"*.
 *
 * ⛔ `SWELLO_API_KEY` IS NOT PART OF THIS and stays in the environment. This
 * getter answers *may we talk to Swello*; `swelloConfig()` answers *with what*.
 * A credential must never live in a row the admin panel renders.
 *
 * ⚠️ KILL-SWITCH FRESHNESS — the same worker/web split-cache caveat as
 * `getStripeConnectEnabled`, and it bites harder here because Swello's sweeps
 * live IN the Railway worker: the worker process holds its OWN 30 s cache and
 * `invalidateSettingsCache()` only clears the web process that served the admin
 * PATCH. So the DISPATCH seam — `swelloScheduleDispatchConfig()`, which stands
 * in front of authorization, the claim, the credit debit and the POST that
 * publishes a creator's video — passes `{ fresh: true }`, and an operator
 * flipping this off halts sending within one tick instead of up to 30 s and one
 * more published post later. The READ-ONLY sweeps (account import, receipt
 * reconciliation, status polling, metrics import) use the cached read: they move
 * no money and publish nothing, and a 30 s tail of provider GETs is not worth a
 * database round trip per loop iteration.
 *
 * ⛳ A THROWN READ IS *OFF*, NOT AN EXCEPTION. Unlike every other getter on this
 * module, this one swallows the error. `getSiteSettings` deliberately rethrows a
 * pooler brownout rather than serving fail-closed defaults — correct for payouts,
 * where "we could not read the settings" must not be laundered into a routing
 * decision. Here the same throw would propagate out of `swelloScheduleDispatchConfig()`
 * into `submitReadySwelloPost` / the worker sweeps, where an exception is NOT
 * "Swello is off": it is an unhandled rejection on a publish path whose callers
 * are documented to never fall back to a second rail. A kill switch that fails
 * open — or fails *loud and undefined* — is not a kill switch, so a database that
 * cannot answer means OFF, the post stays on the fully-working legacy rail, and
 * nothing is stamped for a transport that cannot deliver.
 *
 * Pinned by `lib/__tests__/site-settings-swello-kill-switch.test.ts`.
 */
export async function getSwelloEnabled(opts?: {
  fresh?: boolean;
}): Promise<boolean> {
  try {
    const settings = await getSiteSettings(opts);
    // `=== true`, not truthy: a row that predates the migration (a stale cached
    // row, or a read that raced the deploy) yields `undefined`, and the ONLY
    // safe reading of "this column does not exist yet" is OFF. The inverse of
    // `getPayPalAllSendsEnabled`'s `!== false`, and deliberately so — that one
    // brakes a live rail, this one starts one.
    return settings.swelloEnabled === true;
  } catch {
    return false;
  }
}

/**
 * Returns the per-brand Wise-launch allowlist (`SiteSettings.payoutLaunchAllowlist`,
 * default EMPTY). This is an OPTIONAL restriction, NOT a required opt-in list (owner
 * decision 2026-07-22): an EMPTY allowlist means ALL brands are allowed on the Wise rails
 * (the two Wise switches are the only gate); a NON-EMPTY allowlist restricts the Wise
 * rails to the listed brand ids only. The empty-vs-membership semantics live in
 * `lib/payout/launch-gate.ts` (`brandPassesLaunchAllowlist`) — this getter only returns
 * the raw array.
 *
 * ⚠️ KILL-SWITCH FRESHNESS: the launch gate is a MONEY/config seam, so callers pass
 * `{ fresh: true }` so a change to the restriction takes effect within one tick.
 */
export async function getPayoutLaunchAllowlist(opts?: {
  fresh?: boolean;
}): Promise<string[]> {
  const settings = await getSiteSettings(opts);
  return settings.payoutLaunchAllowlist;
}

/**
 * The CREATOR PARTNER-CALL booking link, or null when it is not usable.
 *
 * THE ONE reader of `SiteSettings.partnerCallBookingUrl`. Nothing else in the
 * tree touches that column, so if the owner ever needs the URL to come from
 * somewhere else this function is the only thing that changes.
 *
 * Null is returned for absent / empty / whitespace-only, and for anything that
 * does not parse as an http(s) URL. That last check matters: the value is
 * rendered as an `href` a creator clicks, and a stored `javascript:` string
 * would be a stored-XSS vector handed straight to the browser. Admin PATCH
 * validates on write too; this is the read-side belt to that braces, because
 * the column is also writable by a direct DB edit and by the seed default.
 *
 * A null result means the partner-call gate is ABSENT, not blocked — see
 * lib/creator/partner-call.ts.
 */
export async function getPartnerCallBookingUrl(opts?: {
  fresh?: boolean;
}): Promise<string | null> {
  const settings = await getSiteSettings(opts);
  return normalisePartnerCallBookingUrl(settings.partnerCallBookingUrl);
}

/**
 * Pure form of the check above, so the read-side rule is unit-testable without
 * a database and can be reused by the admin write path.
 */
export function normalisePartnerCallBookingUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  return trimmed;
}

/** Invalidate the in-memory cache (call after PATCH). */
export function invalidateSettingsCache() {
  cached = null;
  cachedAt = 0;
}
