/**
 * GET  /api/admin/settings — return current site settings
 * PATCH /api/admin/settings — update site settings
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSiteSettings, invalidateSettingsCache } from "@/lib/site-settings";
import { prisma } from "@/lib/prisma";
import { resetShutdownCache } from "@/lib/shutdown";
import { Prisma } from "@prisma/client";
import { callerAdminGrants, requireAdminAny } from "@/lib/admin-auth";
import type { AdminGrant } from "@/lib/admin/surfaces";
import {
  filterUnreadableSettings,
  stripUnpermittedSettings,
} from "@/lib/admin/settings-permissions";

/**
 * SHARED ROUTE — the Settings tab AND the Creator Roadmap tab both write here.
 * Reaching the route is any-of; WHICH FIELDS you may actually write is decided
 * per key in lib/admin/settings-permissions.ts, because this endpoint takes the
 * whole hydrated form in one save.
 */
const SETTINGS_ROUTE_GRANTS: readonly AdminGrant[] = [
  "page:settings",
  "page:creator-roadmap",
];
import { toNum } from "@/lib/money";
import { normaliseEmail } from "@/lib/email/outbox";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  creatorRoadmapOverridesFingerprint,
  parseCreatorRoadmapOverrides,
} from "@/lib/creator/onboarding-roadmap-overrides";
import {
  buildCreatorOnboardingRoadmap,
  resolveCreatorNavRules,
} from "@/lib/creator/onboarding-roadmap-shared";

/**
 * Ops-alert recipients (task #183): a comma-separated list of email addresses
 * that receive ops / system-health alert emails. When non-empty this becomes
 * the AUTHORITATIVE recipient list (see lib/admin-recipients.ts). Accepts:
 *   - `undefined` — field omitted, leaves the stored value untouched.
 *   - `null` / `""` / whitespace-only — clears the override, falling back to
 *     ADMIN_ALERT_EMAILS env then adminRole=ADMIN users.
 *   - a comma-separated list — every non-empty entry must pass a STRICT email
 *     shape check before storage.
 *
 * Validation is deliberately strict (charset allow-list, not just "has an @"):
 * these addresses flow verbatim into provider `to:` fields for emails carrying
 * sensitive operational detail, so angle brackets, semicolons, control chars
 * (CR/LF header-injection), and zero-width unicode are all rejected — not
 * merely tolerated. The value is also CANONICALIZED on write (trim, lowercase,
 * de-dupe, single ", " separator) so the stored DB state is unambiguous and
 * read-side parsing can never disagree with what the admin saw.
 */
/** ASCII control chars + DEL, plus common header-injection / smuggling delimiters. */
const FORBIDDEN_OPS_TOKEN_RE = /[\x00-\x1f\x7f;<>]/;
/** Zero-width / format chars that can hide extra recipients after canonicalization. */
const FORBIDDEN_OPS_UNICODE_RE = /[\u200B-\u200D\uFEFF\u00AD\u2060]/;

/** Strict allow-list for a single canonicalised (lowercase) ops-alert address. */
const OPS_RECIPIENT_RE =
  /^[a-z0-9._%+-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/;

const OPS_ALERT_EMAIL_ERROR =
  "Each ops-alert recipient must be a valid email address";

function rawOpsTokenIsValid(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true; // empty comma-slot — dropped on canonicalize
  if (FORBIDDEN_OPS_TOKEN_RE.test(raw) || FORBIDDEN_OPS_UNICODE_RE.test(raw)) {
    return false;
  }
  const email = normaliseEmail(trimmed);
  return OPS_RECIPIENT_RE.test(email);
}

const opsAlertEmailsSchema = z
  .string()
  .max(2000)
  .nullish()
  // Validate each RAW comma-token BEFORE canonicalization so CR/LF, semicolons,
  // angle brackets, and zero-width unicode cannot slip through a post-hoc regex.
  .superRefine((v, ctx) => {
    if (v == null) return;
    for (const raw of v.split(",")) {
      if (!rawOpsTokenIsValid(raw)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: OPS_ALERT_EMAIL_ERROR });
        return;
      }
    }
  })
  .transform((v) => {
    if (v == null) return v; // null clears / undefined leaves untouched
    // Canonicalize on write: trim, lowercase (normaliseEmail), de-dupe, ", " separator.
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of v.split(",")) {
      const entry = normaliseEmail(raw);
      if (!entry || seen.has(entry)) continue;
      seen.add(entry);
      out.push(entry);
    }
    return out.join(", "); // whitespace-only input canonicalizes to "" (clear)
  });

const patchSchema = z.object({
  prePostScrollMin: z.number().int().min(1).max(60).optional(),
  postPostScrollMin: z.number().int().min(1).max(60).optional(),
  maxFreeRefreshes: z.number().int().min(0).max(100).optional(),
  maxProRefreshes: z.number().int().min(0).max(100).optional(),
  maxMaxRefreshes: z.number().int().min(0).max(100).optional(),
  // Edits included per billing period. null = unlimited, 0 = editing paused.
  proMonthlyEditLimit: z.number().int().min(0).max(1000).nullable().optional(),
  maxMonthlyEditLimit: z.number().int().min(0).max(1000).nullable().optional(),
  viewFreezeDays: z.number().int().min(1).max(365).optional(),
  // Pay stack 3 (cycle payout maturity window) — platform default a campaign
  // inherits when it has no override of its own (lib/pay-cycle-maturity.ts).
  cyclePayoutMode: z.enum(["CYCLE_ONLY", "MATURITY_WINDOW"]).optional(),
  maturityWindowDays: z.number().int().min(1).max(365).optional(),
  maintenanceMode: z.boolean().optional(),
  // Master switch for automatic Stripe Connect creator payouts (default ON).
  stripeConnectEnabled: z.boolean().optional(),
  // Wise-launch switches (spec 3.1), CANONICAL Prisma field names, seeded OFF:
  //   • wiseAutoBatchEnabled — gates the AUTOMATIC Wise batch lane only.
  //   • wiseAllSendsEnabled  — the GLOBAL emergency stop for EVERY Wise send incl. manual.
  wiseAutoBatchEnabled: z.boolean().optional(),
  wiseAllSendsEnabled: z.boolean().optional(),
  // PayPal EMERGENCY STOP — the PayPal analogue of wiseAllSendsEnabled, but seeded
  // ON (`@default(true)`): it is a BRAKE for an already-live rail, not a launch gate.
  // Accepting it here is what makes it flippable WITHOUT A DEPLOY, which is the whole
  // point — PATCH {"paypalAllSendsEnabled": false} halts every brand-credentialed
  // PayPal send within one payment. `.optional()`, so a client that never sends the
  // key (e.g. the admin panel's full-form save, which does not yet render a toggle
  // for it) leaves the stored value untouched and can never clobber an engaged stop.
  paypalAllSendsEnabled: z.boolean().optional(),
  // Discord trending-drops PLATFORM kill switch (U6, plan §7). Default OFF,
  // fail-closed on an absent row (opposite posture from the PayPal switch
  // above — see getTrendingDropsEnabled). `.optional()` so an admin-panel
  // save that never renders this toggle yet leaves the stored value alone.
  trendingDropsEnabled: z.boolean().optional(),
  mcpConnectorMode: z.enum(["OFF", "ADMIN", "ALL"]).optional(),
  // Per-brand Wise-launch allowlist (spec 3.1): a BOUNDED array of brand ids. Empty ⇒
  // nobody launched (fail-closed). Entries are trimmed, de-duped, and capped on write.
  payoutLaunchAllowlist: z
    .array(z.string().trim().min(1).max(200))
    .max(1000)
    .optional(),
  // LEGACY alias (pre-rename): still accepted so an un-migrated admin client keeps working.
  // The DB column rename was additive (`wiseAutoBatchEnabled @map("wisePayoutsEnabled")`),
  // so writing this KEY straight to Prisma would be an unknown-argument error — it is
  // NORMALIZED to wiseAutoBatchEnabled in the handler (canonical wins if both are sent).
  wisePayoutsEnabled: z.boolean().optional(),
  // Inspiration settings
  inspirationAutoRefresh: z.boolean().optional(),
  inspirationRefreshHour: z.number().int().min(0).max(23).optional(),
  inspirationMaxScrapePerRun: z.number().int().min(1).max(500).optional(),
  // Auto view-refresh settings
  autoRefreshEnabled: z.boolean().optional(),
  autoRefreshHour: z.number().int().min(0).max(23).optional(),
  // Unified refresh orchestrator hour (dual-writes legacy hours during transition).
  // `.nullish()` — NOT `.optional()` — because the GET emits this column's `null`
  // default, and the admin panel's "Save settings" button PATCHes the WHOLE hydrated
  // form back verbatim. `.optional()` accepts `undefined` but REJECTS `null`, so a
  // full-form save 400'd wholesale (taking every other field, incl. the Wise launch
  // switches, down with it). null round-trips as a no-op on this Int? column.
  refreshOrchestratorHour: z.number().int().min(0).max(23).nullish(),
  // Brand billing settings
  brandSeatPriceUsd: z.number().min(0).optional(),
  brandCalendlyUrl: z.string().url().max(2048).nullish(),
  // Creator partner-call booking link. `.nullish()` for the same reason as
  // brandCalendlyUrl: the admin panel PATCHes the whole hydrated form back, so
  // a stored null must round-trip rather than 400 the entire save.
  //
  // `.url()` alone accepts `javascript:` and `data:` — zod only checks that
  // `new URL()` parses. This value is rendered as an href a creator clicks, so
  // the protocol is pinned to http(s) here as well as on read
  // (normalisePartnerCallBookingUrl). Both sides, because the column is also
  // reachable by a direct DB edit.
  partnerCallBookingUrl: z
    .string()
    .url()
    .max(2048)
    .refine((v) => /^https?:\/\//i.test(v), {
      message: "Booking link must start with http:// or https://",
    })
    .nullish(),
  // Ops-alert recipients (admin-managed override; see schema above)
  opsAlertEmails: opsAlertEmailsSchema,
  /**
   * CREATOR onboarding roadmap content overrides (owner 2026-08-15). Authored
   * at /admin?tab=creator-roadmap.
   *
   * ⚠️ SANITISED ON WRITE, NOT MERELY SHAPE-CHECKED. `parseCreatorRoadmapOverrides`
   * is the trust boundary for this column: it caps title/description length,
   * refuses any href that is not an in-app path or an http(s) URL (the value is
   * rendered as an `href` a creator clicks, so a stored `javascript:` string
   * would be stored XSS), drops unknown keys, and cannot represent
   * `optional: false` / `hidden: false` — so no admin PATCH can clear a
   * code-computed optional and switch off the Discord fail-open valve.
   *
   * ⚠️ THE BLOB IS REPLACED WHOLE, NOT MERGED, AND THAT IS THE RESET MECHANISM.
   * Resetting a field means sending the blob without that key. A server-side
   * deep merge would make "delete this key" unexpressible and freeze every
   * value the owner ever saved.
   *
   * ⚠️ Applying the parser here rather than trusting the client also means a
   * blob written before a later shape change is re-normalised on the next save.
   */
  creatorRoadmapOverrides: z
    .unknown()
    .optional()
    .transform((v) =>
      v === undefined
        ? undefined
        : // Prisma's `InputJsonValue` demands a string index signature, which a
          // named interface does not have. The parser's output IS a plain JSON
          // object by construction — it only ever assigns string/`true` leaves
          // it built itself — so this asserts a fact the type system cannot see
          // rather than papering over an unchecked value. `costOverrides`, the
          // other Json column on this row, is `z.record(...)` and needs no cast
          // for exactly the reason this one does.
          (parseCreatorRoadmapOverrides(v) as Prisma.InputJsonObject),
    ),
});

// ─── GET ─────────────────────────────────────────────────────────────────────

export async function GET(_req: NextRequest) {
  const { error } = await requireAdminAny(SETTINGS_ROUTE_GRANTS);
  if (error) return error;

  const settings = await getSiteSettings();
  // brandSeatPriceUsd is a Decimal money column — serialize (audit P1-8).
  //
  // ⚠️ FILTERED BY THE SAME PER-FIELD MAP THE PATCH STRIPS WITH. This GET is
  // reachable with `page:creator-roadmap` alone (the roadmap blob rides this
  // route), and an unfiltered row handed that admin the ops alert recipients,
  // the payout allowlist and the seat price. A full admin is untouched —
  // `callerAdminGrants()` returns null for them and nothing is removed.
  return NextResponse.json(
    filterUnreadableSettings(
      { ...settings, brandSeatPriceUsd: toNum(settings.brandSeatPriceUsd) },
      await callerAdminGrants(),
    ),
  );
}

// ─── PATCH ───────────────────────────────────────────────────────────────────

async function patchHandler(req: NextRequest) {
  const { error } = await requireAdminAny(SETTINGS_ROUTE_GRANTS);
  if (error) return error;

  const body = await req.json().catch(() => ({}));

  /**
   * OPTIMISTIC CONCURRENCY FOR THE CREATOR ROADMAP BLOB.
   *
   * That column is replaced WHOLE, because an absent key is what "reset this
   * field back to the code default" means — a server-side deep merge would
   * make deletion unexpressible and freeze every value ever saved. The price
   * of whole-blob replace is that a write is only as good as the read it was
   * built on, and there are two ways that read is not real:
   *
   *   · the GET failed and the form fell back to something, so the save
   *     carries no knowledge of what is stored;
   *   · the GET succeeded an hour ago and someone else has saved since.
   *
   * Both used to end in silent, total loss of the stored overrides. So a write
   * to this column MUST declare the value it believes it is replacing, and the
   * server checks it against the CURRENT stored value.
   *
   * ⚠️ READ FROM THE RAW BODY, DELIBERATELY NOT FROM THE ZOD SCHEMA. The
   * baseline is a request parameter, not a column: keeping it out of
   * `patchSchema` means `z.object`'s unknown-key stripping guarantees it can
   * never reach `updateData` and be written to the database as a field.
   *
   * ⚠️ EVERY OTHER SETTING IS UNAFFECTED. The handshake is scoped to a PATCH
   * that actually mentions this column, so the Settings and Costs tabs — which
   * share this route — are not dragged into it.
   */
  const rawBody = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;

  /**
   * ── PER-FIELD PERMISSIONS (owner 2026-08-27) ────────────────────────────
   * Runs on the RAW body — BEFORE the roadmap handshake below, BEFORE zod, and
   * BEFORE the `wisePayoutsEnabled → wiseAutoBatchEnabled` normalisation
   * further down (that legacy alias would otherwise be a bypass straight to
   * the Wise rail). `rawBody` is the same object as `body`, so the deletions
   * are what zod parses.
   *
   * A FULL ADMIN is untouched: `callerAdminGrants()` returns null for them and
   * nothing is stripped, so their save is byte-for-byte what it always was.
   *
   * We STRIP rather than 400 because "Save settings" PATCHes the whole
   * hydrated form; rejecting the body would make the tab unusable for every
   * scoped admin. The dropped names come back so the UI can say so out loud.
   */
  const callerGrants = await callerAdminGrants();
  // The connector kill switch must refuse an unauthorized save explicitly (SR-44).
  if (Object.prototype.hasOwnProperty.call(rawBody, "mcpConnectorMode") &&
      callerGrants !== null && !callerGrants.includes("settings.security")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const droppedKeys = stripUnpermittedSettings(rawBody, callerGrants);

  if (Object.prototype.hasOwnProperty.call(rawBody, "creatorRoadmapOverrides")) {
    if (!Object.prototype.hasOwnProperty.call(rawBody, "creatorRoadmapOverridesBaseline")) {
      return NextResponse.json(
        {
          error:
            "Refusing to save the creator roadmap without the value it replaces. Reload the tab and try again.",
        },
        { status: 400 },
      );
    }

    // FRESH, never the 30s cache: a cached copy could predate another admin's
    // save and would wave through the exact overwrite this check exists to
    // stop.
    let current;
    try {
      current = await getSiteSettings({ fresh: true });
    } catch {
      // FAILS CLOSED. If the current value cannot be read we cannot tell a
      // first write from an overwrite, and guessing costs the owner their
      // stored copy. Same deploy-ordering window that makes the CREATOR read
      // degrade to defaults makes this write refuse.
      return NextResponse.json(
        {
          error:
            "Could not read the saved creator roadmap, so nothing was saved. Try again in a moment.",
        },
        { status: 503 },
      );
    }

    /**
     * ROUTE GATING IS THE ONE BEHAVIOUR AN ADMIN CAN CHANGE, SO IT IS REFUSED
     * LOUDLY RATHER THAN SANITISED QUIETLY.
     *
     * Everything else in this blob is copy: a dropped field is a cosmetic miss,
     * so the parser silently drops it. A dropped GATE is different — the admin
     * would believe a feature is locked when it is not, or the reverse. So an
     * unsafe mapping comes back 422 with the reason, and nothing is stored.
     *
     * Validated against the EFFECTIVE steps of the blob being saved (its own
     * href overrides included), because moving a step's link is what turns a
     * safe gating table into a circular one.
     */
    const incoming = parseCreatorRoadmapOverrides(rawBody.creatorRoadmapOverrides);
    if (incoming.navRules) {
      const { violations } = resolveCreatorNavRules(
        incoming.navRules,
        buildCreatorOnboardingRoadmap(
          {
            campaignCount: 0,
            accountCount: 0,
            plannedPostCount: 0,
            publishedPostCount: 0,
            discordJoinConfigured: true,
            partnerCallRequired: true,
          },
          "FREE",
          // Copy/href overrides only. Passing the navRules here would let the
          // builder drop them before we get to judge them.
          { steps: incoming.steps, order: incoming.order },
        ).steps,
      );
      if (violations.length > 0) {
        return NextResponse.json(
          {
            error: "Those feature gates would lock creators out, so nothing was saved.",
            violations,
          },
          { status: 422 },
        );
      }
    }

    const storedNow = creatorRoadmapOverridesFingerprint(current.creatorRoadmapOverrides);
    const claimed = creatorRoadmapOverridesFingerprint(
      rawBody.creatorRoadmapOverridesBaseline,
    );
    if (storedNow !== claimed) {
      return NextResponse.json(
        {
          error:
            "The creator roadmap changed since this tab loaded it, so nothing was saved.",
          current: parseCreatorRoadmapOverrides(current.creatorRoadmapOverrides),
        },
        { status: 409 },
      );
    }
  }

  const parsed = patchSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  // When a CONCRETE orchestrator hour is set, keep legacy columns in sync until the
  // Phase 2 cutover. Guard with `!= null` (excludes BOTH undefined and null): the
  // inspirationRefreshHour / autoRefreshHour columns are NON-nullable, so mirroring a
  // round-tripped `null` (the schema now accepts it) into them would throw at upsert.
  const updateData = { ...parsed.data };
  if (updateData.refreshOrchestratorHour != null) {
    updateData.inspirationRefreshHour = updateData.refreshOrchestratorHour;
    updateData.autoRefreshHour = updateData.refreshOrchestratorHour;
  }

  // Normalize the legacy Wise switch alias → the canonical Prisma field. Writing the legacy
  // KEY (`wisePayoutsEnabled`) to Prisma would be an unknown-argument error post-rename; the
  // canonical `wiseAutoBatchEnabled` wins if BOTH are sent. Never persist the legacy key.
  if (updateData.wisePayoutsEnabled !== undefined) {
    if (updateData.wiseAutoBatchEnabled === undefined) {
      updateData.wiseAutoBatchEnabled = updateData.wisePayoutsEnabled;
    }
    delete updateData.wisePayoutsEnabled;
  }

  // Canonicalize the launch allowlist on write: trim, drop empties, de-dupe (order-stable),
  // so the stored array is unambiguous and the fail-closed membership test can never
  // disagree with what the admin saw.
  if (Array.isArray(updateData.payoutLaunchAllowlist)) {
    const seen = new Set<string>();
    updateData.payoutLaunchAllowlist = (
      updateData.payoutLaunchAllowlist as string[]
    ).reduce<string[]>((out, raw) => {
      const id = raw.trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
      return out;
    }, []);
  }

  const updated = await prisma.siteSettings.upsert({
    where: { id: "default" },
    update: updateData,
    create: { id: "default", ...updateData },
  });

  invalidateSettingsCache();
  // The shutdown switch (maintenanceMode) flips at once on this instance;
  // other instances follow within lib/shutdown.ts SHUTDOWN_CACHE_MS.
  resetShutdownCache();

  /**
   * brandSeatPriceUsd is a Decimal money column — serialize (audit P1-8).
   *
   * ⚠️ FILTERED BY THE SAME READ-SIDE TWIN AS THE GET. Per-field permissions
   * that only bind on WRITE are not per-field permissions
   * (lib/admin/settings-permissions.ts:96-108). The strip above is correct — a
   * `settings.ops` holder cannot WRITE the Wise kill switches, the ops alert
   * recipients or the partner-call booking URL — but this response handed all
   * of them back on the way out, so one Save read every field the GET
   * deliberately withholds. A full admin is untouched: `callerGrants` is null
   * for them and nothing is removed.
   *
   * `droppedKeys` is attached AFTER the filter — it is a request outcome, not
   * a settings column, and the panel needs it to say what was refused.
   */
  return NextResponse.json({
    ...filterUnreadableSettings(
      { ...updated, brandSeatPriceUsd: toNum(updated.brandSeatPriceUsd) },
      callerGrants,
    ),
    // Names of the fields this caller was not allowed to write. Empty for a
    // full admin. A silent partial save is how an operator ends up believing a
    // payout rail is off when it is not.
    droppedKeys,
  });
}

export const PATCH = routeHandler("admin/settings PATCH", patchHandler);
