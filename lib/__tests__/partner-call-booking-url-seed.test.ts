/**
 * lib/__tests__/partner-call-booking-url-seed.test.ts
 *
 * The partner-call booking link exists in FOUR places that must agree:
 *   1. the Prisma schema `@default(...)` on SiteSettings.partnerCallBookingUrl
 *   2. the migration's ADD COLUMN default AND its backfill UPDATE
 *   3. `DEFAULT_PARTNER_CALL_BOOKING_URL` in lib/site-settings.ts (the
 *      in-memory mirror an unseeded/absent row falls back to)
 *
 * If any pair drifts, the failure is silent and nasty in a specific way: the
 * in-memory default says "configured" while the database says NULL (or vice
 * versa), so the gate is live for some readers and absent for others. This
 * test is a static parse of both files — no database, no network.
 *
 * It also pins the SEPARATION from `brandCalendlyUrl`, which is a different
 * meeting for a different audience and must never be repointed at creators.
 *
 * Comments are STRIPPED before matching. The schema doc-comments discuss both
 * URLs at length, and prose has beaten real code in this repo more than once.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { DEFAULT_PARTNER_CALL_BOOKING_URL } from "@/lib/site-settings";
// The repo's QUOTE-AWARE stripper. A naive `//` regex is not merely
// imprecise here, it is actively wrong: the seeded value is an `https://`
// URL, so a line-comment regex eats the very literal this test exists to
// compare. Reusing the shared helper is the fix and the lesson.
import { stripComments } from "@/__tests__/design/strip-comments";

const ROOT = process.cwd();

const schema = stripComments(
  readFileSync(path.join(ROOT, "prisma", "schema.prisma"), "utf8"),
);

const MIG_ROOT = path.join(ROOT, "prisma", "migrations");
const migrationSql = readdirSync(MIG_ROOT, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => readFileSync(path.join(MIG_ROOT, e.name, "migration.sql"), "utf8"))
  .map((sql) => sql.replace(/--[^\n]*/g, " "))
  .join("\n");

describe("the seeded booking URL agrees everywhere", () => {
  it("is a plain https URL (it is rendered as an href a creator clicks)", () => {
    expect(DEFAULT_PARTNER_CALL_BOOKING_URL.startsWith("https://")).toBe(true);
  });

  it("the schema default matches lib/site-settings.ts", () => {
    const m = schema.match(
      /partnerCallBookingUrl\s+String\?\s+@default\("([^"]+)"\)/,
    );
    expect(m, "SiteSettings.partnerCallBookingUrl must carry an @default").not.toBeNull();
    expect(m![1]).toBe(DEFAULT_PARTNER_CALL_BOOKING_URL);
  });

  it("a migration adds the column with the SAME default", () => {
    expect(migrationSql).toMatch(
      new RegExp(
        `ADD COLUMN "partnerCallBookingUrl" TEXT DEFAULT '${DEFAULT_PARTNER_CALL_BOOKING_URL.replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&",
        )}'`,
      ),
    );
  });

  it("the migration ALSO backfills the already-seeded singleton row", () => {
    // ADD COLUMN ... DEFAULT backfills on modern Postgres, but the settings
    // singleton is the one row whose NULL would silently disable the feature,
    // so the UPDATE is explicit — and IS NULL-guarded so a re-run cannot
    // clobber a value an operator has since changed.
    expect(migrationSql).toMatch(/UPDATE\s+"SiteSettings"/);
    expect(migrationSql).toMatch(/WHERE\s+"partnerCallBookingUrl"\s+IS\s+NULL/);
  });

  it("the self-attested marker column exists on User with no default", () => {
    expect(schema).toMatch(/partnerCallBookedAt\s+DateTime\?/);
    expect(schema).not.toMatch(/partnerCallBookedAt\s+DateTime\?\s+@default/);
    expect(migrationSql).toMatch(
      /ADD COLUMN "partnerCallBookedAt" TIMESTAMP\(3\)/,
    );
  });
});

describe("the partner-call link is NOT brandCalendlyUrl", () => {
  it("both columns exist and are distinct", () => {
    expect(schema).toMatch(/brandCalendlyUrl\s+String\?/);
    expect(schema).toMatch(/partnerCallBookingUrl\s+String\?/);
  });

  it("brandCalendlyUrl still has NO default (it is a brand sales link, unset by design)", () => {
    expect(schema).not.toMatch(/brandCalendlyUrl\s+String\?\s+@default/);
  });

  it("no source file reads brandCalendlyUrl for the partner call", () => {
    // The creator-facing resolver is getPartnerCallBookingUrl(); if anyone
    // ever wires the brand link into it, this goes red.
    const siteSettings = stripComments(
      readFileSync(path.join(ROOT, "lib", "site-settings.ts"), "utf8"),
    );
    const resolver = siteSettings.slice(
      siteSettings.indexOf("export async function getPartnerCallBookingUrl"),
      siteSettings.indexOf("export function normalisePartnerCallBookingUrl"),
    );
    expect(resolver.length).toBeGreaterThan(0);
    expect(resolver).not.toContain("brandCalendlyUrl");
    expect(resolver).toContain("partnerCallBookingUrl");
  });
});
