/**
 * CreatorSettingsSections · Plan & Billing — Ultra tier user-facing purge
 * (owner directive 2026-07-23).
 *
 * Static-source guard (see app/__tests__/landing-no-ultra-tier.test.ts for
 * the convention this mirrors). The dedicated "Ultra: managed plan with full
 * access — contact support to change billing." copy is removed; a
 * hypothetical ULTRA-flagged account now degrades into the SAME "You have
 * full access to all features." branch as PRO/MAX (never the "Upgrade to
 * PRO" fallback, which would be actively wrong for an account that already
 * has full access) — it does not crash or lose its billing message.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const source = readFileSync(
  new URL("../CreatorSettingsSections.tsx", import.meta.url),
  "utf8",
);

describe("CreatorSettingsSections has no user-facing Ultra tier copy", () => {
  it("the dedicated 'Ultra: managed plan' billing sentence is gone", () => {
    expect(source).not.toContain("Ultra: managed plan");
    expect(source).not.toContain("Ultra:");
  });

  it("Connected Accounts rows truncate the handle and keep Disconnect on the row", () => {
    expect(source).toContain('data-testid="connected-account-row"');
    expect(source).toContain("truncate text-sm font-medium text-themed");
    expect(source).toContain("h-7 shrink-0 px-2 text-xs");
    expect(source).not.toMatch(
      /Connected Accounts[\s\S]{0,400}xl:grid-cols-3/,
    );
  });

});
