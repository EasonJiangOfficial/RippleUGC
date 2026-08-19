/**
 * Tests for lib/oauth-pfm-return — the pfm_return cookie that carries the
 * connected platform + campaign across PFM's param-less Quickstart redirect.
 *
 * Added alongside the Facebook integration: FACEBOOK must round-trip through
 * the cookie exactly like IG/TikTok/YouTube (the callback recovers the
 * platform from it), and junk platforms must still be rejected (the cookie
 * is attacker-writable in principle — validation is the trust boundary).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import {
  ACCOUNTS_SURFACE_PATH,
  ACCOUNTS_SURFACE_PATHNAME,
} from "@/lib/accounts-surface";
import {
  PFM_CONFIRM_PARAM,
  parsePfmCallbackParams,
  safePfmReturnUrl,
  safeWizardReturnUrl,
  pfmAccountChoiceInterstitial,
  readPfmReturnCookie,
  setPfmReturnCookie,
  setWizardReturnCookie,
  readWizardReturnCookie,
  mapPfmFailureDetail,
  type PfmReturn,
} from "@/lib/oauth-pfm-return";

/** Write the cookie with the real setter, then re-read it with the reader. */
function roundTrip(data: PfmReturn): PfmReturn | null {
  const res = NextResponse.next();
  setPfmReturnCookie(res, data);
  const raw = res.cookies.get("pfm_return")!.value;
  const req = new NextRequest("https://app.example.com/api/oauth/post-for-me/callback", {
    headers: { cookie: `pfm_return=${encodeURIComponent(raw)}` },
  });
  return readPfmReturnCookie(req);
}

function readRaw(rawValue: string): PfmReturn | null {
  const req = new NextRequest("https://app.example.com/x", {
    headers: { cookie: `pfm_return=${encodeURIComponent(rawValue)}` },
  });
  return readPfmReturnCookie(req);
}

describe("pfm_return cookie round-trip", () => {
  it.each(["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"] as const)(
    "round-trips platform %s",
    (platform) => {
      expect(roundTrip({ platform, campaignId: null })).toEqual({
        platform,
        campaignId: null,
      });
    },
  );

  it("round-trips FACEBOOK with a campaignId", () => {
    expect(
      roundTrip({ platform: "FACEBOOK", campaignId: "camp-7" }),
    ).toEqual({ platform: "FACEBOOK", campaignId: "camp-7" });
  });
});

describe("pfm_return cookie validation", () => {
  it("rejects an unknown platform", () => {
    expect(
      readRaw(JSON.stringify({ platform: "MYSPACE", campaignId: null })),
    ).toBeNull();
  });

  it("rejects a lowercase facebook slug (canonical enum value only)", () => {
    expect(
      readRaw(JSON.stringify({ platform: "facebook", campaignId: null })),
    ).toBeNull();
  });

  it("rejects malformed JSON", () => {
    expect(readRaw("{not json")).toBeNull();
  });

  it("rejects a non-string campaignId", () => {
    expect(
      readRaw(JSON.stringify({ platform: "FACEBOOK", campaignId: 42 })),
    ).toBeNull();
  });

  it("returns null when the cookie is absent", () => {
    const req = new NextRequest("https://app.example.com/x");
    expect(readPfmReturnCookie(req)).toBeNull();
  });
});


describe("pfmAccountChoiceInterstitial", () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
    delete process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE;
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("returns HTML with confirm link for Instagram", () => {
    const req = new NextRequest(
      "https://app.example.com/api/oauth/instagram?campaignId=c1",
    );
    const res = pfmAccountChoiceInterstitial(req, "INSTAGRAM");
    expect(res.headers.get("content-type")).toContain("text/html");
    return res.text().then((body) => {
      expect(body).toContain("Confirm the Instagram account first");
      expect(body).toContain(`${PFM_CONFIRM_PARAM}=1`);
    });
  });

  it("Instagram gets the Business/Creator + login requirements callout, with NO Facebook Page mention, under the default (Login with Instagram) connection type", () => {
    const req = new NextRequest(
      "https://app.example.com/api/oauth/instagram?campaignId=c1",
    );
    const res = pfmAccountChoiceInterstitial(req, "INSTAGRAM");
    return res.text().then((body) => {
      expect(body).toContain("Before you continue");
      expect(body).toContain("Business");
      expect(body).toContain("Creator");
      expect(body).not.toContain("Facebook Page");
      // The callout still tells the creator they sign in with Instagram
      // rather than Facebook, but a RippleUGC-hosted page carrying Instagram
      // branding must NEVER instruct credential entry — that reads as
      // impersonation to Google Safe Browsing. Sign-in happens on
      // instagram.com, and the copy has to say so.
      expect(body).toContain("Instagram's own site");
      expect(body).toContain("never sees or stores your password");
      expect(body).not.toContain("username and password");
      expect(body).toContain("Approve");
      expect(body).toContain("If Instagram tells you to switch");
      expect(body).toContain("3 dots");
    });
  });

  it("Instagram gets the Business/Creator + linked Facebook Page requirements callout when POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE=facebook", () => {
    process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE = "facebook";
    const req = new NextRequest(
      "https://app.example.com/api/oauth/instagram?campaignId=c1",
    );
    const res = pfmAccountChoiceInterstitial(req, "INSTAGRAM");
    return res.text().then((body) => {
      expect(body).toContain("Before you continue");
      expect(body).toContain("Business");
      expect(body).toContain("Creator");
      expect(body).toContain("Facebook Page");
      expect(body).toContain("Approve");
      expect(body).toContain("If Instagram tells you to switch");
      expect(body).toContain("3 dots");
    });
  });

  it.each(["TIKTOK", "YOUTUBE"] as const)(
    "%s does NOT get the Instagram-specific requirements callout",
    (platform) => {
      const req = new NextRequest(
        `https://app.example.com/api/oauth/${platform.toLowerCase()}?campaignId=c1`,
      );
      const res = pfmAccountChoiceInterstitial(req, platform);
      return res.text().then((body) => {
        expect(body).not.toContain("Before you continue");
        expect(body).not.toContain("Facebook Page");
        expect(body).not.toContain("If Instagram tells you to switch");
      });
    },
  );

  it.each(["INSTAGRAM", "TIKTOK", "YOUTUBE"] as const)(
    "%s gets the new-window/tab return note",
    (platform) => {
      const req = new NextRequest(
        `https://app.example.com/api/oauth/${platform.toLowerCase()}?campaignId=c1`,
      );
      const res = pfmAccountChoiceInterstitial(req, platform);
      return res.text().then((body) => {
        expect(body).toContain("new window or tab");
        expect(body).toContain("come back to this page");
      });
    },
  );
});

/* ------------------------------------------------------------------ *
 * Transport-aware copy.
 *
 * The interstitial used to say "close this popup" and "this opens in a new
 * window or tab" UNCONDITIONALLY. On the same-tab path (mobile, or desktop
 * with popups blocked) that instructs the user to close a popup that does not
 * exist and promises a window that will never open — two of the biggest
 * connect populations reading the other one's instructions.
 *
 * The transport MUST come from the query, not the oauth_transport cookie: this
 * function returns before the start route sets that cookie, so a cookie read
 * would silently be "popup" forever. The tests below therefore drive it purely
 * off `?transport=`.
 * ------------------------------------------------------------------ */
describe("pfmAccountChoiceInterstitial — transport-aware copy", () => {
  function body(url: string, opts?: { transport?: "popup" | "redirect" }) {
    return pfmAccountChoiceInterstitial(
      new NextRequest(url),
      "INSTAGRAM",
      opts,
    ).text();
  }

  it("an UNSTAMPED URL keeps the popup copy byte-for-byte (back-compatible default)", async () => {
    const html = await body("https://app.example.com/api/oauth/instagram");
    expect(html).toContain("close this popup");
    expect(html).toContain("new window or tab");
  });

  it("transport=popup renders the popup copy explicitly", async () => {
    const html = await body(
      "https://app.example.com/api/oauth/instagram?campaignId=c1&transport=popup",
    );
    expect(html).toContain("close this popup");
    expect(html).toContain("new window or tab");
    expect(html).toContain("come back to this page");
  });

  it("transport=redirect renders SAME-TAB copy and never mentions a popup or a new window", async () => {
    const html = await body(
      "https://app.example.com/api/oauth/instagram?campaignId=c1&transport=redirect",
    );
    expect(html).toContain("switch accounts in this tab");
    expect(html).toContain("This continues in this tab");
    expect(html).toContain("land back on RippleUGC");
    // The two strings that were flat-out wrong on this path.
    expect(html).not.toContain("close this popup");
    expect(html).not.toContain("new window or tab");
  });

  it.each(["TIKTOK", "YOUTUBE"] as const)(
    "%s branches on transport too (not an Instagram-only fix)",
    async (platform) => {
      const html = await pfmAccountChoiceInterstitial(
        new NextRequest(
          `https://app.example.com/api/oauth/${platform.toLowerCase()}?transport=redirect`,
        ),
        platform,
      ).text();
      expect(html).not.toContain("close this popup");
      expect(html).toContain("This continues in this tab");
    },
  );

  it("an EXPLICIT opts.transport wins over the query param", async () => {
    const html = await body(
      "https://app.example.com/api/oauth/instagram?transport=popup",
      { transport: "redirect" },
    );
    expect(html).toContain("This continues in this tab");
    expect(html).not.toContain("close this popup");
  });

  it("a garbage transport value falls back to the safe popup copy", async () => {
    const html = await body(
      "https://app.example.com/api/oauth/instagram?transport=carrier-pigeon",
    );
    expect(html).toContain("close this popup");
  });
});

/* ------------------------------------------------------------------ *
 * The multi-account dead-end needs an ACTION, not just prose.
 *
 * The "if Instagram tells you to switch" block described two workarounds and
 * then offered exactly one control — Continue, straight back into the dead end
 * it had just described. These tests pin the two escape hatches, and pin the
 * one thing that would quietly re-break it: the copyable URL must be the
 * IN-APP surface, never the OAuth-start URL (requireSession returns a bare
 * JSON 401 there, so pasting it into a private window — the exact workaround
 * the copy recommends — would dead-end again).
 * ------------------------------------------------------------------ */
describe("pfmAccountChoiceInterstitial — recovery actions", () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, NEXTAUTH_URL: "https://app.example.com" };
    delete process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE;
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  function igBody(opts?: { campaignId?: string | null }) {
    return pfmAccountChoiceInterstitial(
      new NextRequest("https://app.example.com/api/oauth/instagram"),
      "INSTAGRAM",
      opts,
    ).text();
  }

  it("offers a logout link that opens safely in a new tab", async () => {
    const html = await igBody();
    expect(html).toContain("https://www.instagram.com/accounts/logout/");
    // target=_blank without rel=noopener hands the opened tab a window.opener
    // reference back to this page.
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
  });

  it("offers the CAMPAIGN surface as the copyable URL when a campaignId is passed", async () => {
    const html = await igBody({ campaignId: "camp_7" });
    expect(html).toContain("https://app.example.com/campaigns/camp_7");
    expect(html).toContain("private window");
  });

  it("falls back to the accounts surface, not the deleted /accounts route", async () => {
    const html = await igBody({ campaignId: null });
    expect(html).toContain(`https://app.example.com${ACCOUNTS_SURFACE_PATH}`);
    expect(html).not.toMatch(/https:\/\/app\.example\.com\/accounts(?:["'<]|$)/);
    const code = /<code>([\s\S]*?)<\/code>/.exec(html)?.[1] ?? "";
    expect(code).not.toContain("/api/oauth/");
    expect(code).not.toContain("/accounts");
    expect(code).toContain(ACCOUNTS_SURFACE_PATH);
  });

  it("NEVER offers the OAuth-start URL to paste (it 401s with raw JSON in a fresh window)", async () => {
    const html = await igBody({ campaignId: "camp_7" });
    // The copyable <code> block must not carry an /api/oauth/ address.
    const code = /<code>([\s\S]*?)<\/code>/.exec(html)?.[1] ?? "";
    expect(code).not.toContain("/api/oauth/");
    expect(code).toContain("/campaigns/camp_7");
  });

  it("escapes a hostile campaignId instead of injecting markup", async () => {
    const html = await igBody({ campaignId: '"><script>alert(1)</script>' });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain('"><script');
  });

  it.each(["TIKTOK", "YOUTUBE"] as const)(
    "%s gets NO Instagram recovery block",
    async (platform) => {
      const html = await pfmAccountChoiceInterstitial(
        new NextRequest(
          `https://app.example.com/api/oauth/${platform.toLowerCase()}`,
        ),
        platform,
        { campaignId: "camp_7" },
      ).text();
      expect(html).not.toContain("instagram.com/accounts/logout");
      expect(html).not.toContain("If Instagram tells you to switch");
      expect(html).not.toContain("<code>");
    },
  );

  it("renders a dark-mode block (the PFM interstitial had none)", async () => {
    const html = await igBody();
    expect(html).toContain("prefers-color-scheme: dark");
  });
});

describe("parsePfmCallbackParams", () => {
  it("parses accountIds from query params", () => {
    const req = new NextRequest(
      "https://app.example.com/api/oauth/post-for-me/callback?accountIds=sa_1&accountIds=sa_2&platform=TIKTOK",
      {
        headers: {
          cookie: 'pfm_return=' + encodeURIComponent(JSON.stringify({ platform: "INSTAGRAM", campaignId: "c1" })),
        },
      },
    );
    const parsed = parsePfmCallbackParams(req, ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"]);
    expect(parsed.platformParam).toBe("TIKTOK");
    expect(parsed.providerAccountIds).toEqual(["sa_1", "sa_2"]);
    expect(parsed.campaignIdRaw).toBe("c1");
  });

  it("detects explicit PFM failure via isSuccess=false", () => {
    const req = new NextRequest(
      "https://app.example.com/api/oauth/post-for-me/callback?isSuccess=false&error=denied",
    );
    const parsed = parsePfmCallbackParams(req, ["INSTAGRAM"]);
    expect(parsed.isExplicitFailure).toBe(true);
    expect(parsed.providerError).toBe("denied");
  });
});


describe("safePfmReturnUrl", () => {
  it("allows relative paths", () => {
    expect(safePfmReturnUrl("/campaigns/c1")).toBe("/campaigns/c1");
  });

  it("rejects open-redirect shaped values", () => {
    expect(safePfmReturnUrl("@evil.com/path")).toBe(ACCOUNTS_SURFACE_PATH);
    expect(safePfmReturnUrl("//evil.com")).toBe(ACCOUNTS_SURFACE_PATH);
    expect(safePfmReturnUrl("https://evil.com")).toBe(ACCOUNTS_SURFACE_PATH);
  });
});

describe("safeWizardReturnUrl — strict allow-list (open-redirect fence)", () => {
  it("allows the join wizard path WITH its query preserved", () => {
    expect(safeWizardReturnUrl("/campaigns/join?master=m1")).toBe(
      "/campaigns/join?master=m1",
    );
  });

  it("allows the bare /accounts path", () => {
    // ⚠️ The allow-list matches the PATHNAME after the query is stripped, so
    // BOTH the bare pathname and the full ACCOUNTS_SURFACE_PATH (which
    // carries ?accounts=1) must round-trip. If only the bare form were
    // allow-listed, every OAuth route would silently fall back to its
    // default and a wizard connect would land on the wrong page — with the
    // type-checker and the rest of this suite still green.
    expect(safeWizardReturnUrl(ACCOUNTS_SURFACE_PATHNAME)).toBe(
      ACCOUNTS_SURFACE_PATHNAME,
    );
    expect(safeWizardReturnUrl(ACCOUNTS_SURFACE_PATH)).toBe(
      ACCOUNTS_SURFACE_PATH,
    );
  });

  it("rejects an OFF-allow-list in-app path (returns null, not the value)", () => {
    // A valid relative path safePfmReturnUrl would accept, but NOT on the
    // wizard allow-list — the finish flow must not resume into an arbitrary page.
    expect(safeWizardReturnUrl("/campaigns/victim-campaign")).toBeNull();
    expect(safeWizardReturnUrl("/admin")).toBeNull();
    expect(safeWizardReturnUrl("/campaigns/join-evil")).toBeNull();
  });

  it("rejects every open-redirect shape", () => {
    expect(safeWizardReturnUrl("//evil.com")).toBeNull();
    expect(safeWizardReturnUrl("https://evil.com/campaigns/join")).toBeNull();
    expect(safeWizardReturnUrl("/\\evil.com")).toBeNull();
    expect(safeWizardReturnUrl("@evil.com")).toBeNull();
    expect(safeWizardReturnUrl("http://evil.com")).toBeNull();
    // A path that only STARTS like the allow-list but tunnels a protocol.
    expect(
      safeWizardReturnUrl("/accounts@evil.com"),
    ).toBeNull();
  });

  it("rejects empty / nullish", () => {
    expect(safeWizardReturnUrl("")).toBeNull();
    expect(safeWizardReturnUrl(null)).toBeNull();
    expect(safeWizardReturnUrl(undefined)).toBeNull();
  });
});

describe("pfm_return cookie carries an allow-listed returnUrl", () => {
  it("round-trips a valid wizard returnUrl", () => {
    expect(
      roundTrip({
        platform: "INSTAGRAM",
        campaignId: null,
        returnUrl: "/campaigns/join?master=m1",
      }),
    ).toEqual({
      platform: "INSTAGRAM",
      campaignId: null,
      returnUrl: "/campaigns/join?master=m1",
    });
  });

  it("DROPS an off-allow-list returnUrl at set-time (defense in depth)", () => {
    // The setter should never persist an open-redirect target even if a caller
    // forgot to pre-validate — platform + campaignId still round-trip.
    expect(
      roundTrip({
        platform: "TIKTOK",
        campaignId: null,
        returnUrl: "https://evil.com/steal",
      }),
    ).toEqual({ platform: "TIKTOK", campaignId: null });
  });

  it("DROPS an off-allow-list returnUrl at read-time (attacker-written cookie)", () => {
    // A hand-crafted cookie carrying a forbidden returnUrl must have it stripped
    // by the reader (the cookie is attacker-writable in principle).
    expect(
      readRaw(
        JSON.stringify({
          platform: "INSTAGRAM",
          campaignId: null,
          returnUrl: "//evil.com",
        }),
      ),
    ).toEqual({ platform: "INSTAGRAM", campaignId: null });
  });
});

describe("parsePfmCallbackParams — cookie returnUrl becomes returnUrlBase", () => {
  it("prefers the cookie's allow-listed returnUrl over the default /accounts", () => {
    const req = new NextRequest(
      "https://app.example.com/api/oauth/post-for-me/callback?platform=INSTAGRAM",
      {
        headers: {
          cookie:
            "pfm_return=" +
            encodeURIComponent(
              JSON.stringify({
                platform: "INSTAGRAM",
                campaignId: null,
                returnUrl: "/campaigns/join?master=m9",
              }),
            ),
        },
      },
    );
    const parsed = parsePfmCallbackParams(req, [
      "INSTAGRAM",
      "TIKTOK",
      "YOUTUBE",
      "FACEBOOK",
    ]);
    expect(parsed.returnUrlBase).toBe("/campaigns/join?master=m9");
    expect(parsed.campaignIdRaw).toBeNull();
  });

  it("falls back to /accounts when no cookie returnUrl is present", () => {
    const req = new NextRequest(
      "https://app.example.com/api/oauth/post-for-me/callback?platform=INSTAGRAM",
    );
    const parsed = parsePfmCallbackParams(req, ["INSTAGRAM"]);
    expect(parsed.returnUrlBase).toBe(ACCOUNTS_SURFACE_PATH);
  });
});

/* ------------------------------------------------------------------ *
 * P2-1 — wizard_return cookie for the DIRECT (reviewer) OAuth providers.
 * Their return destination is derived from the OAuth state (campaignId) and
 * defaults to /accounts for an account-level connect, so without this cookie a
 * reviewer's same-tab join-wizard connect is ejected to /accounts. Validated
 * with the SAME strict allow-list at both set- and read-time.
 * ------------------------------------------------------------------ */
describe("wizard_return cookie (direct providers, P2-1)", () => {
  function roundTripWizard(returnUrl: string | null): string | null {
    const res = NextResponse.next();
    setWizardReturnCookie(res, returnUrl);
    const cookie = res.cookies.get("wizard_return");
    if (!cookie) return null;
    const req = new NextRequest("https://app.example.com/api/oauth/instagram/callback", {
      headers: { cookie: `wizard_return=${encodeURIComponent(cookie.value)}` },
    });
    return readWizardReturnCookie(req);
  }

  it("round-trips an allow-listed wizard path (query preserved)", () => {
    expect(roundTripWizard("/campaigns/join?master=m1")).toBe(
      "/campaigns/join?master=m1",
    );
    expect(roundTripWizard(ACCOUNTS_SURFACE_PATH)).toBe(ACCOUNTS_SURFACE_PATH);
  });

  it("does NOT set the cookie for an off-allow-list or open-redirect value", () => {
    for (const bad of [
      "//evil.com",
      "https://evil.com",
      "/campaigns/other",
      "/settings",
      "@evil.com",
      null,
    ]) {
      const res = NextResponse.next();
      setWizardReturnCookie(res, bad);
      expect(res.cookies.get("wizard_return")).toBeUndefined();
    }
  });

  it("READ re-validates: a tampered off-list cookie value resolves to null", () => {
    const req = new NextRequest("https://app.example.com/api/oauth/tiktok/callback", {
      headers: { cookie: `wizard_return=${encodeURIComponent("//evil.com")}` },
    });
    expect(readWizardReturnCookie(req)).toBeNull();
  });

  it("returns null when the cookie is absent", () => {
    const req = new NextRequest("https://app.example.com/api/oauth/youtube/callback");
    expect(readWizardReturnCookie(req)).toBeNull();
  });

  it("sets the cookie httpOnly + SameSite=Lax + path=/", () => {
    const res = NextResponse.next();
    setWizardReturnCookie(res, "/campaigns/join?master=m2");
    const cookie = res.cookies.get("wizard_return")!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe("lax");
    expect(cookie.path).toBe("/");
  });
});

describe("mapPfmFailureDetail — bounded, allow-listed detail slug for a Post-For-Me explicit failure", () => {
  it("maps 'No valid accounts found' -> no_valid_accounts", () => {
    expect(mapPfmFailureDetail("No valid accounts found")).toBe(
      "no_valid_accounts",
    );
  });

  it("is case/whitespace tolerant", () => {
    expect(mapPfmFailureDetail("  NO VALID ACCOUNTS FOUND  ")).toBe(
      "no_valid_accounts",
    );
  });

  it("maps 'No code provided' -> cancelled", () => {
    expect(mapPfmFailureDetail("No code provided")).toBe("cancelled");
  });

  it("maps an unrecognized/absent upstream error -> generic (never echoes raw text)", () => {
    expect(mapPfmFailureDetail("access_denied")).toBe("generic");
    expect(mapPfmFailureDetail("Some arbitrary PFM prose <script>")).toBe(
      "generic",
    );
    expect(mapPfmFailureDetail(null)).toBe("generic");
    expect(mapPfmFailureDetail(undefined)).toBe("generic");
  });
});
