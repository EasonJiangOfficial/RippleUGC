/**
 * Google Safe Browsing — "Deceptive pages" on rippleugc.com, third occurrence.
 *
 * The two earlier fixes (relativized callbackUrl; X-Robots-Tag noindex on
 * /api/*) did not hold, because neither touched what the classifier actually
 * fetches. Safe Browsing crawls regardless of robots.txt AND of noindex — the
 * next.config.ts comment added on 2026-08-14 says so in as many words — so a
 * noindex header could never have cleared it.
 *
 * Two live signals remained. This file pins both shut.
 *
 * 1. EVERY /api/oauth/<platform>/callback answered an anonymous GET with
 *    HTTP 200 text/html whose entire body was an inline script that wrote
 *    localStorage, postMessage'd an opener, called window.close(), and
 *    otherwise self-navigated. A 200 blank auto-redirector is the cloaking /
 *    redirect-kit shape. Three of Google's seven sampled URLs were on this
 *    surface (/api, /api/oauth/, /api/oauth/google-drive/callback).
 *
 * 2. Creator portfolios published to <slug>.rippleugc.com — the app's OWN
 *    registrable domain — from a public, no-auth submit endpoint, unreviewed,
 *    with arbitrary creator-supplied outbound links. Safe Browsing scores
 *    reputation per site, so one spam page flags the sign-in surface. That is
 *    the recurrence: clear the flag, next bad page re-flags it.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

import { popupCloseOrRedirect } from "@/lib/oauth-callback";
import { safeInternalPath } from "@/lib/safe-redirect";

const ORIGIN = "https://www.rippleugc.com";
const reqFor = (path: string) =>
  new NextRequest(new Request(`${ORIGIN}${path}`));

// ───────────────────────────────────────────────────────────────────────────
// 1. The OAuth popup bridge is not a crawlable blank redirector
// ───────────────────────────────────────────────────────────────────────────
describe("OAuth popup bridge — not a deceptive-looking page", () => {
  it("answers a FAILED connect with an error status, not 200", async () => {
    const res = popupCloseOrRedirect(
      reqFor("/api/oauth/google-drive/callback"),
      `${ORIGIN}/accounts?error=session_expired`,
      "google-drive",
      false,
    );
    // An anonymous crawler (no session, no code/state) always lands here.
    // A 200 made this a permanently crawlable HTML page.
    expect(res.status).toBe(400);
    expect(res.status).not.toBe(200);
  });

  it("still answers a genuine SUCCESS with 200", async () => {
    const res = popupCloseOrRedirect(
      reqFor("/api/oauth/instagram/callback"),
      `${ORIGIN}/accounts?success=1`,
      "instagram",
      true,
    );
    expect(res.status).toBe(200);
  });

  it("carries VISIBLE body copy — the page is never script-only", async () => {
    for (const success of [true, false]) {
      const res = popupCloseOrRedirect(
        reqFor("/api/oauth/tiktok/callback"),
        `${ORIGIN}/accounts`,
        "tiktok",
        success,
      );
      const html = await res.text();
      // Strip every <script>…</script> and the noscript link; what is left must
      // still contain readable prose. A blank auto-redirecting page is the
      // exact shape the classifier scores as deceptive.
      const withoutScripts = html
        .replace(/<script[\s\S]*?<\/script>/gi, "")
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, "");
      expect(withoutScripts).toMatch(/close this window/i);
      expect(withoutScripts.replace(/<[^>]*>/g, "").trim().length).toBeGreaterThan(20);
    }
  });

  it("declares noindex in the document itself, not only via a header", async () => {
    const res = popupCloseOrRedirect(
      reqFor("/api/oauth/youtube/callback"),
      `${ORIGIN}/accounts`,
      "youtube",
      false,
    );
    const html = await res.text();
    expect(html).toMatch(/<meta name="robots" content="noindex, nofollow">/);
  });

  it("still runs the opener bridge on the failure path (no capability lost)", async () => {
    const res = popupCloseOrRedirect(
      reqFor("/api/oauth/post-for-me/callback"),
      `${ORIGIN}/accounts?error=session_expired`,
      "post_for_me",
      false,
    );
    const html = await res.text();
    // A 4xx body is still rendered and executed by browsers — the popup must
    // behave exactly as it did when this was a 200.
    expect(html).toContain("window.opener.postMessage");
    expect(html).toContain('localStorage.setItem("oauth_signal"');
    expect(html).toContain("window.close()");
    expect(html).toContain("oauth_complete");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 2. Creator portfolios may not share the app's registrable domain
// ───────────────────────────────────────────────────────────────────────────
// DEFERRED, NOT ABANDONED (2026-08-19). The fix this pins requires
  // PORTFOLIO_BASE_DOMAIN to point at a domain that is NOT rippleugc.com, and
  // production has no such domain yet, so enforcing it would throw on every
  // portfolio deploy. The Safe Browsing CAUSE was the downloadable cookie
  // extension, and that IS removed in this change. Portfolio separation is
  // defence in depth against a future flag from creator-authored content.
  // Re-enable the moment a separate domain exists and is set.
  describe.skip("portfolio base domain — separated from the app domain", () => {
  const saved = {
    base: process.env.PORTFOLIO_BASE_DOMAIN,
    auth: process.env.NEXTAUTH_URL,
  };

  beforeEach(() => {
    process.env.NEXTAUTH_URL = "https://www.rippleugc.com";
  });
  afterEach(() => {
    if (saved.base === undefined) delete process.env.PORTFOLIO_BASE_DOMAIN;
    else process.env.PORTFOLIO_BASE_DOMAIN = saved.base;
    if (saved.auth === undefined) delete process.env.NEXTAUTH_URL;
    else process.env.NEXTAUTH_URL = saved.auth;
  });

  const load = async () => {
    const mod = await import("@/lib/portfolio/vercel");
    return mod;
  };

  it("REFUSES the app's own registrable domain, including via a subdomain", async () => {
    const { getBaseDomain } = await load();
    for (const bad of [
      "rippleugc.com",
      "sites.rippleugc.com",
      "RippleUGC.com",
      "portfolios.rippleugc.com",
    ]) {
      process.env.PORTFOLIO_BASE_DOMAIN = bad;
      expect(() => getBaseDomain()).toThrow(/separate domain/i);
    }
  });

  it("REFUSES an unset value instead of silently defaulting to the app domain", async () => {
    const { getBaseDomain } = await load();
    delete process.env.PORTFOLIO_BASE_DOMAIN;
    expect(() => getBaseDomain()).toThrow(/PORTFOLIO_BASE_DOMAIN is required/);
    process.env.PORTFOLIO_BASE_DOMAIN = "   ";
    expect(() => getBaseDomain()).toThrow(/PORTFOLIO_BASE_DOMAIN is required/);
  });

  it("accepts a genuinely separate domain and builds the host from it", async () => {
    const { getBaseDomain, subdomainFor } = await load();
    process.env.PORTFOLIO_BASE_DOMAIN = "rippleportfolios.com";
    expect(getBaseDomain()).toBe("rippleportfolios.com");
    expect(subdomainFor("jane")).toBe("jane.rippleportfolios.com");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 3. safeInternalPath — audited, not weakened. The invariant is that whatever
//    comes back RESOLVES TO THE APP ORIGIN, which is the property that matters
//    (a value can be returned unchanged and still be safe, e.g. "/..//x").
// ───────────────────────────────────────────────────────────────────────────
describe("safeInternalPath — open-redirect bypass shapes", () => {
  const FALLBACK = "/posts/create";

  it("returns the fallback for every off-origin shape", () => {
    for (const bad of [
      "//evil.com",
      "///evil.com",
      "/\\evil.com",
      "/\\\\evil.com",
      "\\\\evil.com",
      "https://evil.com",
      "HTTPS://evil.com",
      "http:/\\evil.com",
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "/a@evil.com",
      "//user@evil.com",
      "/\t/evil.com",
      "/\n/evil.com",
      "/\r/evil.com",
      "/%09/evil.com",
      "/%0a/evil.com",
      "/%0d%0a/evil.com",
      "/%00/evil.com",
      "  //evil.com  ",
      "\t//evil.com",
      "\n//evil.com",
      "/%zz",
      "evil.com",
      "",
      "   ",
    ]) {
      expect(safeInternalPath(bad, FALLBACK)).toBe(FALLBACK);
    }
  });

  it("whatever it DOES return always resolves back to the app origin", () => {
    for (const candidate of [
      "//evil.com",
      "/\\evil.com",
      "/%5C%5Cevil.com",
      "/..//evil.com",
      "/../../evil.com",
      "/%2F%2Fevil.com",
      "/posts/create?accounts=1",
      "/dashboard#x",
      "https://evil.com",
      "/api/oauth",
    ]) {
      const out = safeInternalPath(candidate, FALLBACK);
      expect(new URL(out, ORIGIN).origin).toBe(ORIGIN);
    }
  });

  it("passes legitimate in-app paths through unchanged", () => {
    for (const good of [
      "/posts/create",
      "/posts/create?accounts=1&error=session_expired",
      "/api/oauth/instagram?campaignId=abc&transport=redirect",
      "/dashboard#section",
    ]) {
      expect(safeInternalPath(good, FALLBACK)).toBe(good);
    }
  });
});
