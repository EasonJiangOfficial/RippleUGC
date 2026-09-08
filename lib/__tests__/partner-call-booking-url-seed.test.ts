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
const EXPECTED_PARTNER_CALL_BOOKING_URL =
  "https://calendly.com/swello-ai/onboarding";
const RETIRED_PARTNER_CALL_BOOKING_URL =
  "https://calendar.app.google/qxYquvptmbEYugkJA";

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
  it("uses the Swello onboarding calendar everywhere by default", () => {
    expect(DEFAULT_PARTNER_CALL_BOOKING_URL).toBe(
      EXPECTED_PARTNER_CALL_BOOKING_URL,
    );
  });

  it("the schema default matches lib/site-settings.ts", () => {
    const m = schema.match(
      /partnerCallBookingUrl\s+String\?\s+@default\("([^"]+)"\)/,
    );
    expect(m, "SiteSettings.partnerCallBookingUrl must carry an @default").not.toBeNull();
    expect(m![1]).toBe(DEFAULT_PARTNER_CALL_BOOKING_URL);
  });

  it("a migration advances the database default to the SAME URL", () => {
    expect(migrationSql).toMatch(
      new RegExp(
        `ALTER COLUMN\\s+"partnerCallBookingUrl"\\s+SET DEFAULT '${DEFAULT_PARTNER_CALL_BOOKING_URL.replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&",
        )}'`,
      ),
    );
  });

  it("repoints only rows still using the retired default", () => {
    expect(migrationSql).toMatch(/UPDATE\s+"SiteSettings"/);
    expect(migrationSql).toContain(
      `SET "partnerCallBookingUrl" = '${EXPECTED_PARTNER_CALL_BOOKING_URL}'`,
    );
    expect(migrationSql).toContain(
      `WHERE "partnerCallBookingUrl" = '${RETIRED_PARTNER_CALL_BOOKING_URL}'`,
    );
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
