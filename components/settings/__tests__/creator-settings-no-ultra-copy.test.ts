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

  it("an ULTRA-plan account still degrades into the 'full access' branch (not stranded on the wrong message)", () => {
    // The ternary that used to have a dedicated `profile?.plan === "ULTRA"`
    // branch now groups ULTRA with PRO/MAX ahead of the "You have full
    // access" string, rather than falling through to "Upgrade to PRO".
    const fullAccessBranch = source.match(
      /profile\?\.plan === "PRO" \|\|\s*\n\s*profile\?\.plan === "MAX" \|\|\s*\n\s*profile\?\.plan === "ULTRA"\s*\n\s*\? "You have full access to all features\."/,
    );
    expect(fullAccessBranch).not.toBeNull();
  });

  it("Connected Accounts rows truncate the handle and keep Disconnect on the row", () => {
    expect(source).toContain('data-testid="connected-account-row"');
    expect(source).toContain("truncate text-sm font-medium text-themed");
    expect(source).toContain("h-7 shrink-0 px-2 text-xs");
    expect(source).not.toMatch(
      /Connected Accounts[\s\S]{0,400}xl:grid-cols-3/,
    );
  });

  it("the plan Badge and 'Manage billing' button still recognize ULTRA (functional gate, not marketing copy — left intact)", () => {
    // These are boolean plan-comparison checks, never rendered "Ultra" text
    // to the user, so they were deliberately left alone by the purge.
    const ultraMentions = source.match(/profile\?\.plan === "ULTRA"/g) ?? [];
    expect(ultraMentions.length).toBeGreaterThanOrEqual(2);
  });
});
