/**
 * THE OAUTH RETURN PATH — the one that fails in production, not in CI.
 *
 * The Auto Poster redesign deleted the `/accounts` ROUTE (D5). Ten live code
 * sites across four providers redirected there: four OAuth start routes, four
 * callbacks, and two shared libs. Miss ONE and a creator who finishes a
 * YouTube/Instagram/TikTok/Facebook connect lands on a 404 — with a green type
 * check, a green test suite, and no way to notice until a user reports it.
 *
 * The PRD calls this out by name ("The OAuth return path is the one that fails
 * loudly in production, so it gets a test"), and its own D5 table undercounted
 * the sites by 5×. So this does not enumerate the sites: it SCANS them. Any
 * new OAuth route, or any future edit that re-types the literal, is caught by
 * construction rather than by remembering to update a list.
 *
 * Two invariants:
 *   1. No OAuth route or shared OAuth lib may emit a bare `"/accounts"`.
 *   2. `safeWizardReturnUrl`'s EXACT-path allow-list must accept the new
 *      target. This is the silent one: without it the function returns null,
 *      the caller falls through to its default, and both the type-checker and
 *      every other test stay green while a reviewer connecting from inside the
 *      join wizard lands on the wrong page.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import {
  ACCOUNTS_SURFACE_PATH,
  ACCOUNTS_SURFACE_PATHNAME,
} from "@/lib/accounts-surface";
import { safeWizardReturnUrl, safePfmReturnUrl } from "@/lib/oauth-pfm-return";

const REPO_ROOT = path.resolve(process.cwd());

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "__tests__" || entry === "node_modules") continue;
      walk(full, out);
    } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

/** Every OAuth start route + callback, plus the two shared helper modules. */
function oauthSourceFiles(): string[] {
  const routes = walk(path.join(REPO_ROOT, "app/api/oauth"));
  const libs = [
    path.join(REPO_ROOT, "lib/oauth-callback.ts"),
    path.join(REPO_ROOT, "lib/oauth-pfm-return.ts"),
    // Not an OAuth module, but it links creators to the same surface: the
    // token-expiry email's "Reconnect accounts" button. It kept a bare
    // "/accounts" through the D5 sweep because the sweep only looked at OAuth
    // files, and an emailed 404 is exactly the production-only failure this
    // guard exists to prevent.
    path.join(REPO_ROOT, "lib/notifications.ts"),
  ];
  return [...routes, ...libs];
}

describe("OAuth return path — /accounts is gone, everything must point at the modal", () => {
  const files = oauthSourceFiles();

  it("finds the OAuth surface it claims to scan (a zero-file scan proves nothing)", () => {
    expect(files.length).toBeGreaterThanOrEqual(10);
  });

  it.each(files.map((f) => path.relative(REPO_ROOT, f)))(
    "%s emits no bare /accounts redirect target",
    (rel) => {
      const source = readFileSync(path.join(REPO_ROOT, rel), "utf8");
      // Strip comments: the prose in these files legitimately explains the
      // history ("… used to default to /accounts …"), and a doc reference is
      // not a redirect. Only executable string literals matter.
      const code = source
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      expect(code).not.toMatch(/["'`]\/accounts["'`]/);
      expect(code).not.toMatch(/["'`]\/accounts\?/);
    },
  );

  it("the replacement target is a real in-app path carrying the modal flag", () => {
    expect(ACCOUNTS_SURFACE_PATH).toBe("/posts/create?accounts=1");
    expect(ACCOUNTS_SURFACE_PATH.startsWith(ACCOUNTS_SURFACE_PATHNAME)).toBe(true);
  });
});

describe("safeWizardReturnUrl — the exact-path allow-list must include the new target", () => {
  it("accepts the accounts surface, WITH its query string", () => {
    expect(safeWizardReturnUrl(ACCOUNTS_SURFACE_PATH)).toBe(
      ACCOUNTS_SURFACE_PATH,
    );
  });

  it("accepts the bare pathname too (the allow-list matches on path)", () => {
    expect(safeWizardReturnUrl(ACCOUNTS_SURFACE_PATHNAME)).toBe(
      ACCOUNTS_SURFACE_PATHNAME,
    );
  });

  it("still accepts the join wizard, query preserved", () => {
    expect(safeWizardReturnUrl("/campaigns/join?master=abc")).toBe(
      "/campaigns/join?master=abc",
    );
  });

  it("still rejects the retired /accounts route", () => {
    expect(safeWizardReturnUrl("/accounts")).toBeNull();
  });

  it("still rejects every open-redirect shape", () => {
    for (const bad of [
      "//evil.com",
      "https://evil.com",
      "@evil.com/path",
      "/\\evil.com",
      "/settings",
    ]) {
      expect(safeWizardReturnUrl(bad)).toBeNull();
    }
  });
});

describe("safePfmReturnUrl — its default moved with the surface", () => {
  it("defaults to the accounts modal, not a 404", () => {
    expect(safePfmReturnUrl(null)).toBe(ACCOUNTS_SURFACE_PATH);
    expect(safePfmReturnUrl("")).toBe(ACCOUNTS_SURFACE_PATH);
  });

  it("still collapses open-redirect shapes onto that default", () => {
    expect(safePfmReturnUrl("//evil.com")).toBe(ACCOUNTS_SURFACE_PATH);
    expect(safePfmReturnUrl("https://evil.com")).toBe(ACCOUNTS_SURFACE_PATH);
  });
});

describe("the accounts surface is reachable — no dangling links anywhere", () => {
  /**
   * A link to `/accounts` from ANY live component is a 404 now. The OAuth
   * scan above covers the redirect targets; this covers the ordinary links,
   * including the two expired-token RECOVERY paths (AccountReconnectBanner and
   * ReconnectAccountsBanner) — if those 404, a creator with a dead token has no way
   * back into the product at all.
   */
  const LINK_SCAN_ROOTS = ["app", "components", "lib"];

  it("no component or lib links to the retired /accounts route", () => {
    const offenders: string[] = [];
    for (const root of LINK_SCAN_ROOTS) {
      for (const file of walk(path.join(REPO_ROOT, root))) {
        const rel = path.relative(REPO_ROOT, file);
        // lib/accounts-surface.ts documents the old literal on purpose.
        if (rel === "lib/accounts-surface.ts") continue;
        const code = readFileSync(file, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/^\s*\/\/.*$/gm, "");
        if (/href=\{?["'`]\/accounts["'`]/.test(code)) offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });
});
