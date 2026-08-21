/**
 * `RETIRED_PROVIDERS` must name providers that actually exist.
 *
 * The list is matched with `Array.includes` against the raw
 * `ConnectedAccount.provider` String column, so a typo does not throw and does
 * not fail the type-checker — it simply matches nothing. The whole point of
 * the 2026-08-20 change is to reach the four creators still on OUTSTAND
 * BEFORE the provider's code is removed; a silent no-match means they hear
 * about it as a publish failure instead, which is the exact outcome the change
 * exists to prevent, and every other test in this directory would still be
 * green.
 *
 * A source guard rather than a behavioural test because the constant is
 * deliberately module-private (there is no reason for a caller to read it).
 * Same shape as __tests__/reconnect-banner-in-app-only.guard.test.ts.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isProviderName } from "@/lib/providers/types";

const SOURCE = readFileSync(
  join(process.cwd(), "lib/accounts/token-expired.ts"),
  "utf8",
);

/** The quoted names inside the `RETIRED_PROVIDERS = [...]` literal. */
function retiredNames(): string[] {
  const literal = SOURCE.match(
    /const RETIRED_PROVIDERS[^=]*=\s*\[([^\]]*)\]/,
  )?.[1];
  expect(
    literal,
    "RETIRED_PROVIDERS array literal not found in lib/accounts/token-expired.ts",
  ).toBeTypeOf("string");
  return Array.from(literal!.matchAll(/"([^"]+)"/g), (m) => m[1]);
}

describe("RETIRED_PROVIDERS", () => {
  it("names only real providers, so no entry can silently match nothing", () => {
    for (const name of retiredNames()) {
      expect(isProviderName(name), `${name} is not a ProviderName`).toBe(true);
    }
  });

  it("spells each name exactly as the provider column stores it (upper case)", () => {
    // The check is `includes(account.provider)` with no normalisation, unlike
    // the platform branch below it which upper-cases. A lower-case entry would
    // match no stored row.
    for (const name of retiredNames()) {
      expect(name).toBe(name.toUpperCase());
    }
  });

  it("still retires OUTSTAND", () => {
    expect(retiredNames()).toContain("OUTSTAND");
  });
});
