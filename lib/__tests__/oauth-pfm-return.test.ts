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


/** Text a user sees before opening any <details>: <summary> labels count,
 * disclosure bodies, <head> and the SVG icons do not. */
function visibleWords(html: string): string[] {
  const body = /<body>([\s\S]*)<\/body>/.exec(html)?.[1] ?? "";
  return body
    .replace(/<details>\s*<summary>([\s\S]*?)<\/summary>[\s\S]*?<\/details>/g, " $1 ")
    .replace(/<svg[\s\S]*?<\/svg>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** The inner HTML of the <details> row whose summary is `label`. */
function detailsRow(html: string, label: string): string | null {
  const re = new RegExp(
    `<details>\\s*<summary>${label.replace(/[?]/g, "\\?")}</summary>([\\s\\S]*?)</details>`,
  );
  return re.exec(html)?.[1] ?? null;
}

describe("pfmAccountChoiceInterstitial", () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
    delete process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE;
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("returns HTML with the confirm link as the primary button", () => {
    const req = new NextRequest(
      "https://app.example.com/api/oauth/instagram?campaignId=c1",
    );
    const res = pfmAccountChoiceInterstitial(req, "INSTAGRAM");
    expect(res.headers.get("content-type")).toContain("text/html");
    return res.text().then((body) => {
      expect(body).toContain("<h1>Connect Instagram</h1>");
      expect(body).toContain(
        `<a class="primary" href="/api/oauth/instagram?campaignId=c1&amp;${PFM_CONFIRM_PARAM}=1">Continue to Instagram</a>`,
      );
    });
  });

  it("puts the Continue button ABOVE every <details> row (near the top, not the bottom)", async () => {
    const html = await pfmAccountChoiceInterstitial(
      new NextRequest("https://app.example.com/api/oauth/instagram"),
      "INSTAGRAM",
    ).text();
    expect(html.indexOf('class="primary"')).toBeGreaterThan(0);
    expect(html.indexOf('class="primary"')).toBeLessThan(html.indexOf("<details>"));
  });

  it("Instagram gets the 3-row checklist with check icons and NO Facebook Page row under the default (Login with Instagram) connection type", () => {
    const req = new NextRequest(
      "https://app.example.com/api/oauth/instagram?campaignId=c1",
    );
    const res = pfmAccountChoiceInterstitial(req, "INSTAGRAM");
    return res.text().then((body) => {
      const rows = [...body.matchAll(/<li><svg class="ck"[\s\S]*?<\/svg><span>([^<]*)<\/span><\/li>/g)].map((m) => m[1]);
      expect(rows).toEqual([
        "Business or Creator account",
        "Sign in on Instagram, not Facebook",
        "Approve every permission",
      ]);
      for (const row of rows) expect(row.split(" ").length).toBeLessThanOrEqual(6);
      expect(body).not.toContain("Facebook Page");
      // The copy still tells the creator they sign in on Instagram, but a
      // RippleUGC-hosted page must NEVER instruct credential entry — that
      // reads as impersonation to Google Safe Browsing.
      expect(body).toContain("RippleUGC never sees your password.");
      expect(body).not.toContain("username and password");
      expect(detailsRow(body, "Instagram says to switch account?")).toContain("3 dots");
    });
  });

  it("Instagram's checklist says 'Linked to a Facebook Page' when POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE=facebook", () => {
    process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE = "facebook";
    const req = new NextRequest(
      "https://app.example.com/api/oauth/instagram?campaignId=c1",
    );
    const res = pfmAccountChoiceInterstitial(req, "INSTAGRAM");
    return res.text().then((body) => {
      expect(body).toContain("<span>Business or Creator account</span>");
      expect(body).toContain("<span>Linked to a Facebook Page</span>");
      expect(body).not.toContain("Sign in on Instagram, not Facebook");
      expect(body).toContain("<span>Approve every permission</span>");
      expect(detailsRow(body, "Instagram says to switch account?")).toContain("3 dots");
    });
  });

  it.each(["TIKTOK", "YOUTUBE"] as const)(
    "%s gets the same structure without the Instagram checklist or switch row",
    (platform) => {
      const req = new NextRequest(
        `https://app.example.com/api/oauth/${platform.toLowerCase()}?campaignId=c1`,
      );
      const res = pfmAccountChoiceInterstitial(req, platform);
      return res.text().then((body) => {
        expect(body).not.toContain('class="checks"');
        expect(body).not.toContain("Facebook Page");
        expect(body).not.toContain("never sees your password");
        expect(detailsRow(body, "Instagram says to switch account?")).toBeNull();
        // Without the Instagram logout link, the private window is the only
        // way to add a SECOND account — it must not be dropped.
        expect(detailsRow(body, "Wrong account?")).toContain("private window");
        expect(detailsRow(body, "Already connected?")).toContain("Adding another? Use a private window.");
        expect(body).toContain(`<p class="lede">Uses the ${platform === "TIKTOK" ? "TikTok" : "YouTube"} account signed in to this browser.</p>`);
      });
    },
  );

  it("collapses the situational help into closed <details> rows with short summaries", async () => {
    const html = await pfmAccountChoiceInterstitial(
      new NextRequest("https://app.example.com/api/oauth/instagram"),
      "INSTAGRAM",
    ).text();
    const summaries = [...html.matchAll(/<summary>([^<]*)<\/summary>/g)].map((m) => m[1]);
    expect(summaries).toEqual([
      "Wrong account?",
      "Instagram says to switch account?",
      "Already connected?",
    ]);
    // Closed by default.
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
    expect(detailsRow(html, "Already connected?")).toContain(
      "It's under Accounts. Reconnecting skips the login screen.",
    );
    const steps = [...(detailsRow(html, "Instagram says to switch account?") ?? "").matchAll(/<li>([^<]*)<\/li>/g)].map((m) => m[1]);
    expect(steps).toHaveLength(2);
    for (const step of steps) expect(step.split(" ").length).toBeLessThanOrEqual(13);
  });

  it("never names Post for Me (users don't know it)", async () => {
    for (const platform of ["INSTAGRAM", "TIKTOK", "YOUTUBE"] as const) {
      const html = await pfmAccountChoiceInterstitial(
        new NextRequest(`https://app.example.com/api/oauth/${platform.toLowerCase()}`),
        platform,
      ).text();
      expect(html).not.toContain("Post for Me");
    }
  });

  it("looks nothing like a credential form (Safe Browsing): no inputs, forms, scripts or images", async () => {
    for (const platform of ["INSTAGRAM", "TIKTOK", "YOUTUBE"] as const) {
      const html = await pfmAccountChoiceInterstitial(
        new NextRequest(`https://app.example.com/api/oauth/${platform.toLowerCase()}`),
        platform,
      ).text();
      expect(html).not.toMatch(/<(input|form|textarea|select|button|script|img)\b/i);
      expect(html.match(/password/gi) ?? []).toHaveLength(platform === "INSTAGRAM" ? 1 : 0);
    }
  });

  it.each([
    // Pinned to the MEASURED count, so the next added word fails here.
    ["INSTAGRAM", undefined, 47],
    ["INSTAGRAM", "facebook", 46],
    ["TIKTOK", undefined, 24],
    ["YOUTUBE", undefined, 24],
  ] as const)(
    "%s (connection type %s) stays under the visible-word budget of %i before any <details> opens",
    async (platform, connectionType, budget) => {
      if (connectionType) process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE = connectionType;
      for (const transport of ["popup", "redirect"] as const) {
        const html = await pfmAccountChoiceInterstitial(
          new NextRequest(`https://app.example.com/api/oauth/${platform.toLowerCase()}`),
          platform,
          { transport },
        ).text();
        expect(visibleWords(html).length).toBeLessThanOrEqual(budget);
      }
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
  const POPUP_HINT = "Finish here, then return to RippleUGC.";
  const TAB_HINT = "You'll return to RippleUGC when done.";

  function body(
    url: string,
    opts?: { transport?: "popup" | "redirect" },
    platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" = "INSTAGRAM",
  ) {
    return pfmAccountChoiceInterstitial(new NextRequest(url), platform, opts).text();
  }

  it("an UNSTAMPED URL keeps the popup copy (back-compatible default)", async () => {
    const html = await body("https://app.example.com/api/oauth/instagram");
    expect(html).toContain(POPUP_HINT);
    expect(html).not.toContain(TAB_HINT);
  });

  it("transport=popup renders the popup copy explicitly", async () => {
    const html = await body(
      "https://app.example.com/api/oauth/instagram?campaignId=c1&transport=popup",
    );
    expect(html).toContain(`<p class="hint">${POPUP_HINT}</p>`);
    const tiktok = await body(
      "https://app.example.com/api/oauth/tiktok?transport=popup",
      undefined,
      "TIKTOK",
    );
    expect(detailsRow(tiktok, "Wrong account?")).toContain(
      "Close this popup, switch accounts or use a private window, then connect again.",
    );
  });

  it("transport=redirect renders SAME-TAB copy and never mentions a popup or a new window", async () => {
    const html = await body(
      "https://app.example.com/api/oauth/instagram?campaignId=c1&transport=redirect",
    );
    expect(html).toContain(`<p class="hint">${TAB_HINT}</p>`);
    // The two things that were flat-out wrong on this path.
    expect(html).not.toMatch(/popup/i);
    expect(html).not.toContain("new window");
    expect(html).not.toContain(POPUP_HINT);
  });

  it.each(["TIKTOK", "YOUTUBE"] as const)(
    "%s branches on transport too (not an Instagram-only fix)",
    async (platform) => {
      const html = await body(
        `https://app.example.com/api/oauth/${platform.toLowerCase()}?transport=redirect`,
        undefined,
        platform,
      );
      expect(html).not.toMatch(/popup/i);
      expect(html).toContain(TAB_HINT);
      expect(detailsRow(html, "Wrong account?")).toContain(
        "Switch accounts in this tab or use a private window, then connect again.",
      );
    },
  );

  it("an EXPLICIT opts.transport wins over the query param", async () => {
    const html = await body(
      "https://app.example.com/api/oauth/instagram?transport=popup",
      { transport: "redirect" },
    );
    expect(html).toContain(TAB_HINT);
    // The href still carries the stale ?transport=popup query; the COPY must not.
    expect(html.replace(/href="[^"]*"/g, "")).not.toMatch(/popup/i);
  });

  it("a garbage transport value falls back to the safe popup copy", async () => {
    const html = await body(
      "https://app.example.com/api/oauth/instagram?transport=carrier-pigeon",
    );
    expect(html).toContain(POPUP_HINT);
  });
});

/* ------------------------------------------------------------------ *
 * The multi-account dead-end needs an ACTION, not just prose.
 *
 * The "if Instagram tells you to switch" block described two workarounds and
 * then offered exactly one control — Continue, straight back into the dead end
 * it had just described. These tests pin the two escape hatches (now inside the
 * "Wrong account?" row), and pin the one thing that would quietly re-break it:
 * the copyable URL must be the IN-APP surface, never the OAuth-start URL
 * (requireSession returns a bare JSON 401 there, so pasting it into a private
 * window — the exact workaround the copy recommends — would dead-end again).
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

  it("offers a logout link, inside 'Wrong account?', that opens safely in a new tab", async () => {
    const row = detailsRow(await igBody(), "Wrong account?") ?? "";
    expect(row).toContain("https://www.instagram.com/accounts/logout/");
    expect(row).toContain(">Log out of Instagram</a>");
    // target=_blank without rel=noopener hands the opened tab a window.opener
    // reference back to this page.
    expect(row).toContain('rel="noopener noreferrer"');
    expect(row).toContain('target="_blank"');
  });

  it("offers the CAMPAIGN surface as the copyable URL when a campaignId is passed", async () => {
    const row = detailsRow(await igBody({ campaignId: "camp_7" }), "Wrong account?") ?? "";
    expect(row).toContain("<code>https://app.example.com/campaigns/camp_7</code>");
    expect(row).toContain("private window");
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
      expect(html).not.toContain("Instagram says to switch account?");
      expect(html).not.toContain("<code>");
    },
  );

  it("renders a dark-mode block", async () => {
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
