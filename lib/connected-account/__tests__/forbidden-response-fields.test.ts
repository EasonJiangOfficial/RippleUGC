/**
 * The two forbidden-field contracts (codex F5-r4). A single combined list let a
 * response-body sentinel iterate a list that DID NOT contain `needsReauthAt`, so
 * needsReauthAt's stripping was never actually proven ("documented but not in the
 * exported array"). This locks the split: SELECT (secrets) vs RESPONSE (superset,
 * incl. needsReauthAt), and that RESPONSE ⊇ SELECT.
 */
import { describe, it, expect } from "vitest";
import {
  CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS,
  CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS,
} from "@/lib/connected-account/forbidden-response-fields";

const SECRETS = [
  "accessToken",
  "refreshToken",
  "pageAccessToken",
  "browserCookies",
  "proxyUrl",
  "fingerprintSeed",
] as const;

const RAW_TIMESTAMPS = ["cookieLinkedAt", "cookieExpiresAt", "needsReauthAt"] as const;

describe("connected-account forbidden-field contracts (F5-r4 split)", () => {
  it("SELECT list is EXACTLY the secret columns (never even queried)", () => {
    expect([...CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS].sort()).toEqual(
      [...SECRETS].sort(),
    );
    // The raw timestamps are selectable for derivation → NOT in the select list.
    for (const ts of RAW_TIMESTAMPS) {
      expect(CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS as readonly string[]).not.toContain(ts);
    }
  });

  it("RESPONSE list is the SUPERSET: every secret PLUS every raw lifecycle timestamp", () => {
    for (const secret of SECRETS) {
      expect(CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS as readonly string[]).toContain(secret);
    }
    for (const ts of RAW_TIMESTAMPS) {
      expect(CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS as readonly string[]).toContain(ts);
    }
    // RESPONSE ⊇ SELECT (structurally).
    for (const key of CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS) {
      expect(CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS as readonly string[]).toContain(key);
    }
    // Exactly SELECT ∪ RAW_TIMESTAMPS — no more, no fewer.
    expect([...CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS].sort()).toEqual(
      [...SECRETS, ...RAW_TIMESTAMPS].sort(),
    );
  });

  it("needsReauthAt IS in the RESPONSE list (the F5 gap) but NOT the SELECT list", () => {
    expect(CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS as readonly string[]).toContain(
      "needsReauthAt",
    );
    expect(CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS as readonly string[]).not.toContain(
      "needsReauthAt",
    );
  });
});
