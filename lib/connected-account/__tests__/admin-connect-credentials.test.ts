/**
 * CREDENTIAL SENTINEL for the admin-connect surface.
 *
 * `adminConnectAccountToCampaign` reads a `ConnectedAccount` and returns part of
 * it, and the admin route serialises that into a response. `ConnectedAccount` is
 * the most credential-dense row in this product — an AES-256-GCM access token, a
 * refresh token, a Page token, encrypted browser cookies and a proxy URL with
 * embedded credentials all live on it, and Prisma's DEFAULT select returns
 * every one of them.
 *
 * So the only thing standing between this feature and a token in an HTTP body
 * is that both reads carry an EXPLICIT `select`. This file is the sentinel for
 * that, driven off the shared
 * `CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS` list rather than a hand-copied
 * one — a new secret column added there is automatically checked here.
 *
 * ~8 sibling sentinels exist for the other routes that touch this table; this
 * is the same guard pointed at the new one.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS,
  CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS,
} from "@/lib/connected-account/forbidden-response-fields";

const DRIVER = readFileSync(
  fileURLToPath(new URL("../admin-connect.ts", import.meta.url)),
  "utf8",
);
const ROUTE = readFileSync(
  fileURLToPath(
    new URL(
      "../../../app/api/admin/campaigns/[id]/connected-accounts/route.ts",
      import.meta.url,
    ),
  ),
  "utf8",
);

/** Executable source — a field named in a comment is not a leak. */
const code = (s: string) =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.replace(/\/\/.*$/, ""))
    .join("\n");

const DRIVER_CODE = code(DRIVER);
const ROUTE_CODE = code(ROUTE);

describe("the admin-connect surface never names a ConnectedAccount secret", () => {
  it.each(
    CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS.filter((f) => f !== "accessToken"),
  )("the driver never mentions `%s`", (field) => {
    expect(DRIVER_CODE).not.toMatch(new RegExp(`\\b${field}\\b`));
  });

  it("accessToken may be written ONLY as the empty partner token, never selected", () => {
    expect(DRIVER_CODE).toMatch(/accessToken:\s*PARTNER_ACCESS_TOKEN/);
    expect(DRIVER_CODE).toMatch(/PARTNER_ACCESS_TOKEN\s*=\s*""/);
    const selects = DRIVER_CODE.match(/select:\s*\{[\s\S]*?\}/g) ?? [];
    for (const block of selects) {
      expect(block).not.toMatch(/\baccessToken\b/);
    }
  });

  it("never mentions a password, login field, or PARTNER role", () => {
    expect(DRIVER_CODE).not.toMatch(/\bpassword\b/i);
    expect(DRIVER_CODE).not.toMatch(/\bRole\.PARTNER\b/);
    expect(DRIVER_CODE).not.toMatch(/role:\s*["']PARTNER["']/);
  });

  it.each(CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS)(
    "the route never mentions `%s`",
    (field) => {
      expect(ROUTE_CODE).not.toMatch(new RegExp(`\\b${field}\\b`));
    },
  );

  it("⛔ EVERY connectedAccount read carries an explicit `select`", () => {
    // The real hazard is not a named secret — nobody types `accessToken` by
    // accident. It is an OMITTED `select`, because Prisma's default projection
    // silently returns all six secret columns. Each read is checked
    // individually rather than counting them.
    // ⚠️ 2026-08-14: `\s{2,}` — not `\s{2,4}` — because the closing-brace
    // indentation is a DELIMITER heuristic, not the property under test. The
    // admin-connect staleness fix nested these calls one level deeper
    // (inside a `$transaction` callback, for atomicity with the write — see
    // that module's docblock), pushing their closing `})` to 8 spaces. The
    // non-greedy `[\s\S]*?` still stops at the FIRST `\n<spaces>})`, which is
    // this call's own close (every nested sub-object inside `where`/`select`
    // closes with `},`, never a bare `})`) — so widening the quantifier does
    // not risk overshooting into an unrelated, more-deeply-nested closer.
    const reads = [
      ...DRIVER_CODE.matchAll(
        /connectedAccount\s*\.\s*(findFirst|findUnique|findMany|update|upsert)\s*\(\s*\{([\s\S]*?)\n\s{2,}\}\)/g,
      ),
    ];
    expect(reads.length).toBeGreaterThanOrEqual(3);
    for (const [, verb, body] of reads) {
      expect(body, `connectedAccount.${verb} has no explicit select`).toMatch(
        /select:\s*\{/,
      );
    }
  });

  it("⛔ the sentinel is not vacuous — it catches a secret added to a select", () => {
    const leaky = `
      const a = await prisma.connectedAccount.findFirst({
        where: { id },
        select: { id: true, accessToken: true },
      });
    `;
    const hits = CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS.filter((f) =>
      new RegExp(`\\b${f}\\b`).test(leaky),
    );
    expect(hits).toEqual(["accessToken"]);
  });

  it("the attribution row carries no account data at all — only ids and times", () => {
    // AdminAccountConnection stores WHO/WHEN, never WHAT the token is. If a
    // future change adds a denormalised username/token here, this is the
    // tripwire.
    const listSelect = DRIVER_CODE.slice(
      DRIVER_CODE.indexOf("adminAccountConnection.findMany"),
    );
    for (const secret of CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS) {
      expect(listSelect).not.toMatch(new RegExp(`\\b${secret}\\b`));
    }
  });
});
