/**
 * GET  /api/admin/settings — return current site settings
 * PATCH /api/admin/settings — update site settings
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSiteSettings, invalidateSettingsCache } from "@/lib/site-settings";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { toNum } from "@/lib/money";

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
const OPS_RECIPIENT_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;

const opsAlertEmailsSchema = z
  .string()
  .max(2000)
  .nullish()
  .transform((v) => {
    if (v == null) return v; // null clears / undefined leaves untouched
    // Canonicalize: split, trim, drop empties, lowercase, de-dupe (stable).
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of v.split(",")) {
      const entry = raw.trim().toLowerCase();
      if (!entry || seen.has(entry)) continue;
      seen.add(entry);
      out.push(entry);
    }
    return out.join(", "); // whitespace-only input canonicalizes to "" (clear)
  })
  .refine(
    (v) => {
      if (!v) return true; // null / "" clears the override
      return v.split(", ").every((e) => OPS_RECIPIENT_RE.test(e));
    },
    { message: "Each ops-alert recipient must be a valid email address" },
  );

const patchSchema = z.object({
  prePostScrollMin: z.number().int().min(1).max(60).optional(),
  postPostScrollMin: z.number().int().min(1).max(60).optional(),
  maxFreeRefreshes: z.number().int().min(0).max(100).optional(),
  maxProRefreshes: z.number().int().min(0).max(100).optional(),
  maxMaxRefreshes: z.number().int().min(0).max(100).optional(),
  viewFreezeDays: z.number().int().min(1).max(365).optional(),
  maintenanceMode: z.boolean().optional(),
  // Inspiration settings
  inspirationAutoRefresh: z.boolean().optional(),
  inspirationRefreshHour: z.number().int().min(0).max(23).optional(),
  inspirationMaxScrapePerRun: z.number().int().min(1).max(500).optional(),
  // Auto view-refresh settings
  autoRefreshEnabled: z.boolean().optional(),
  autoRefreshHour: z.number().int().min(0).max(23).optional(),
  // Brand billing settings
  brandSeatPriceUsd: z.number().min(0).optional(),
  brandCalendlyUrl: z.string().url().max(2048).nullish(),
  // Ops-alert recipients (admin-managed override; see schema above)
  opsAlertEmails: opsAlertEmailsSchema,
});

// ─── GET ─────────────────────────────────────────────────────────────────────

export async function GET(_req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const settings = await getSiteSettings();
  // brandSeatPriceUsd is a Decimal money column — serialize (audit P1-8).
  return NextResponse.json({
    ...settings,
    brandSeatPriceUsd: toNum(settings.brandSeatPriceUsd),
  });
}

// ─── PATCH ───────────────────────────────────────────────────────────────────

export async function PATCH(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const body = await req.json().catch(() => ({}));
  const parsed = patchSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const updated = await prisma.siteSettings.upsert({
    where: { id: "default" },
    update: parsed.data,
    create: { id: "default", ...parsed.data },
  });

  invalidateSettingsCache();

  // brandSeatPriceUsd is a Decimal money column — serialize (audit P1-8).
  return NextResponse.json({
    ...updated,
    brandSeatPriceUsd: toNum(updated.brandSeatPriceUsd),
  });
}
