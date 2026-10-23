/**
 * popupCloseOrRedirect — the OAuth-callback completion signal renderer.
 *
 * These lock two things the connect-outcome fix depends on:
 *
 *  1. The `boundElsewhere` param is STRICTLY ADDITIVE. A 4-arg call (every
 *     non-PFM provider callback) renders the exact pre-change payload shape —
 *     no `boundElsewhere` key, no `be_*` redirect params — so those routes and
 *     their tests stay green.
 *  2. When a PFM callback threads an outcome, it rides BOTH the postMessage/
 *     localStorage structured payload AND the mobile full-page-redirect URL,
 *     and a campaign name carrying `</script>` can NEVER break out of the
 *     inline script (script-safe \uXXXX encoding).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { popupCloseOrRedirect } from "@/lib/oauth-callback";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const ORIGINAL_NEXTAUTH_URL = process.env.NEXTAUTH_URL;

function makeReq(): NextRequest {
  return new NextRequest(
    "https://app.example.com/api/oauth/post-for-me/callback",
    { headers: { "x-nonce": "test-nonce" } },
  );
}

async function render(
  fallbackUrl: string,
  platform: string,
  success: boolean,
  boundElsewhere?: Parameters<typeof popupCloseOrRedirect>[4],
): Promise<string> {
  const res = popupCloseOrRedirect(
    makeReq(),
    fallbackUrl,
    platform,
    success,
    boundElsewhere,
  );
  return res.text();
}

beforeEach(() => {
  process.env.NEXTAUTH_URL = "https://app.example.com";
});
afterEach(() => {
  process.env.NEXTAUTH_URL = ORIGINAL_NEXTAUTH_URL;
});

describe("popupCloseOrRedirect — additive / byte-compatible with the 4 non-PFM callbacks", () => {
  it("a 4-arg (no boundElsewhere) call emits the canonical signal shape, unchanged", async () => {
    const body = await render(
      `https://app.example.com${ACCOUNTS_SURFACE_PATH}&success=youtube`,
      "youtube",
      true,
    );
    // Exact pre-change safeData substring — proves encodeForScript is a no-op
    // for symbol-free payloads and no boundElsewhere key sneaks in.
    expect(body).toContain(
      '{"type":"oauth_complete","platform":"youtube","success":true,"errorReason":null}',
    );
    expect(body).not.toContain("boundElsewhere");
    expect(body).not.toContain("be_reason");
    expect(body).not.toContain("be_platform");
  });

  it("passes an `error` query param through as errorReason unchanged (failure path)", async () => {
    const body = await render(
      `https://app.example.com${ACCOUNTS_SURFACE_PATH}&error=post_for_me_failed`,
      "instagram",
      false,
    );
    expect(body).toContain('"errorReason":"post_for_me_failed"');
    expect(body).toContain('"success":false');
    expect(body).not.toContain("boundElsewhere");
  });

  it("an explicitly-empty boundElsewhere array is treated as none (still byte-shape unchanged)", async () => {
    const body = await render(
      `https://app.example.com${ACCOUNTS_SURFACE_PATH}&success=tiktok`,
      "tiktok",
      true,
      [],
    );
    expect(body).not.toContain("boundElsewhere");
    expect(body).not.toContain("be_reason");
  });
});

describe("popupCloseOrRedirect — notice threading (D2 plan-downgrade rides the popup signal)", () => {
  it("carries a `notice` query param into BOTH the postMessage and storage payloads", async () => {
    const body = await render(
      "https://app.example.com/campaigns/join?master=abc&success=youtube&notice=trial_recycled",
      "youtube",
      true,
    );
    // The popup opener never navigates the redirect URL, so the notice must ride
    // the structured completion signal. postMessage embeds the payload verbatim
    // (unescaped); the localStorage payload is a JS string literal so its quotes
    // are backslash-escaped — assert BOTH channels carry it.
    expect(body).toContain('"notice":"trial_recycled"'); // postMessage payload
    expect(body).toContain('\\"notice\\":\\"trial_recycled\\"'); // storage payload
    // Success payload otherwise intact.
    expect(body).toContain('"success":true');
  });

  it("adds NO notice key when the fallback URL has no notice param (byte-shape unchanged)", async () => {
    const body = await render(
      "https://app.example.com/campaigns/join?master=abc&success=youtube",
      "youtube",
      true,
    );
    expect(body).not.toContain('"notice"');
  });
});

describe("popupCloseOrRedirect — detail threading (Post-For-Me failure slug)", () => {
  it("carries a `detail` query param into BOTH the postMessage and storage payloads", async () => {
    const body = await render(
      `https://app.example.com${ACCOUNTS_SURFACE_PATH}&error=post_for_me_failed&detail=no_valid_accounts&platform=facebook`,
      "facebook",
      false,
    );
    expect(body).toContain('"detail":"no_valid_accounts"'); // postMessage payload
    expect(body).toContain('\\"detail\\":\\"no_valid_accounts\\"'); // storage payload
    expect(body).toContain('"errorReason":"post_for_me_failed"');
    expect(body).toContain('"success":false');
  });

  it("adds NO detail key when the fallback URL has no detail param (byte-shape unchanged for every non-PFM callback)", async () => {
    const body = await render(
      `https://app.example.com${ACCOUNTS_SURFACE_PATH}&error=instagram_denied`,
      "instagram",
      false,
    );
    expect(body).not.toContain('"detail"');
  });
});

describe("popupCloseOrRedirect — bound-elsewhere threading", () => {
  it("threads slot_occupied onto the postMessage payload AND the redirect URL", async () => {
    const body = await render(
      "https://app.example.com/campaigns/c1?success=instagram",
      "instagram",
      true,
      [
        {
          platform: "INSTAGRAM",
          campaignId: "c1",
          campaignName: "Growth Push",
          reason: "slot_occupied",
        },
      ],
    );
    // Structured channel (postMessage + localStorage).
    expect(body).toContain('"reason":"slot_occupied"');
    expect(body).toContain('"campaignName":"Growth Push"');
    // Redirect channel (mobile) — allow-listed query params, percent-encoded.
    expect(body).toContain("be_platform=INSTAGRAM");
    expect(body).toContain("be_campaignId=c1");
    expect(body).toContain("be_reason=slot_occupied");
    expect(body).toContain("be_campaignName=Growth+Push");
  });

  it("caps a null campaign name gracefully (no be_campaignName param, still threads the reason)", async () => {
    const body = await render(
      "https://app.example.com/campaigns/c1?success=tiktok",
      "tiktok",
      true,
      [
        {
          platform: "TIKTOK",
          campaignId: "c2",
          campaignName: null,
          reason: "slot_occupied",
        },
      ],
    );
    expect(body).toContain('"campaignName":null');
    expect(body).toContain("be_reason=slot_occupied");
    expect(body).not.toContain("be_campaignName=");
  });

  it("SECURITY: a campaign name carrying `</script>` cannot break out of the inline script", async () => {
    const body = await render(
      "https://app.example.com/campaigns/c1?success=instagram",
      "instagram",
      true,
      [
        {
          platform: "INSTAGRAM",
          campaignId: "c1",
          campaignName: "</script><script>alert(1)</script>",
          reason: "slot_occupied",
        },
      ],
    );
    // The ONLY real closing tag is the popup's own <script>. The injected name
    // must contribute ZERO additional `</script>` sequences.
    const closers = body.match(/<\/script>/g) ?? [];
    expect(closers).toHaveLength(1);
    // No raw injected opener either.
    expect(body).not.toContain("<script>alert(1)");
    // The dangerous chars survive as script-safe \uXXXX escapes (still valid
    // JSON that the client decodes back to the literal string, inert in React).
    expect(body).toContain("\\u003c");
  });

  it("SECURITY: a campaign name carrying `&`/`<`/`>` is \\uXXXX-escaped in the payload", async () => {
    const body = await render(
      "https://app.example.com/campaigns/c1?success=instagram",
      "instagram",
      true,
      [
        {
          platform: "INSTAGRAM",
          campaignId: "c1",
          campaignName: "A&B<C>D",
          reason: "bound_elsewhere",
        },
      ],
    );
    // Raw angle brackets never reach the rendered script body.
    expect(body).not.toContain("B<C>D");
    expect(body).toContain("\\u0026");
    expect(body).toContain("\\u003c");
    expect(body).toContain("\\u003e");
  });

  it("caps an oversized campaign name before it crosses any channel", async () => {
    const huge = "x".repeat(5_000);
    const body = await render(
      "https://app.example.com/campaigns/c1?success=instagram",
      "instagram",
      true,
      [
        {
          platform: "INSTAGRAM",
          campaignId: "c1",
          campaignName: huge,
          reason: "slot_occupied",
        },
      ],
    );
    // The name is length-capped (≤200) — the full 5 000-char string is never
    // embedded verbatim.
    expect(body).not.toContain(huge);
    expect(body).toContain('"reason":"slot_occupied"');
  });
});

/** Words a user sees with JS off and no row opened: <body> minus the script,
 * the SVG icon and tags. (The noscript Continue button counts.) */
function visibleWords(html: string): string[] {
  const body = /<body>([\s\S]*)<\/body>/.exec(html)?.[1] ?? "";
  return body
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<svg[\s\S]*?<\/svg>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

const h1 = (html: string) => /<h1>([\s\S]*?)<\/h1>/.exec(html)?.[1];
const base = `https://app.example.com${ACCOUNTS_SURFACE_PATH}`;

describe("popupCloseOrRedirect — the visible result page (owner: less wordy, in terms of UI)", () => {
  // Every distinct page the callbacks can render, by the slugs they pass.
  const CASES: ReadonlyArray<
    [string, string, string, boolean, Parameters<typeof popupCloseOrRedirect>[4], string]
  > = [
    ["success", `${base}&success=instagram`, "instagram", true, undefined, "Instagram connected"],
    ["success, unknown slug", `${base}&success=1`, "post_for_me", true, undefined, "Account connected"],
    [
      "success, bound elsewhere",
      "https://app.example.com/campaigns/c1?success=instagram",
      "instagram",
      true,
      [{ platform: "INSTAGRAM", campaignId: "c1", campaignName: "Growth", reason: "bound_elsewhere" }],
      "Instagram connected",
    ],
    ["provider denied", `${base}&error=tiktok_denied`, "tiktok", false, undefined, "Connection cancelled"],
    ["PFM cancelled", `${base}&error=post_for_me_failed&detail=cancelled`, "youtube", false, undefined, "Connection cancelled"],
    ["session expired", `${base}&error=session_expired`, "google-drive", false, undefined, "Session expired"],
    ["wrong platform", `${base}&error=wrong_platform`, "tiktok", false, undefined, "No TikTok account found"],
    ["PFM no valid accounts", `${base}&error=post_for_me_failed&detail=no_valid_accounts`, "facebook", false, undefined, "No Facebook account found"],
    ["account in use", `${base}&error=account_in_use`, "tiktok", false, undefined, "Account already in use"],
    ["no YouTube channel", `${base}&error=youtube_no_channel`, "youtube", false, undefined, "No YouTube channel found"],
    ["generic failure", `${base}&error=exchange_failed`, "youtube", false, undefined, "Couldn&#39;t connect YouTube"],
  ];

  it("does not tell the user to retry when retrying cannot fix it", async () => {
    for (const slug of ["account_in_use", "youtube_no_channel"]) {
      const html = await render(`${base}&error=${slug}`, "youtube", false);
      expect(/<p class="lede">([^<]*)<\/p>/.exec(html)?.[1]).not.toMatch(/try again/i);
    }
  });

  it.each(CASES)("%s: one title, one line, under 30 visible words", async (_n, url, platform, success, be, title) => {
    const html = await render(url, platform, success, be);
    expect(h1(html)).toBe(title);
    expect(html.match(/<p class="lede">/g) ?? []).toHaveLength(1);
    expect(html).toMatch(/<p class="lede">[^<]*close this window[^<]*<\/p>/i);
    expect(visibleWords(html).length).toBeLessThanOrEqual(30);
    // Same look as the other connect pages: shared tokens + dark mode.
    expect(html).toContain("--ink:");
    expect(html).toContain("prefers-color-scheme: dark");
    // Never a form, an input, or an image logo on an /api/oauth page.
    expect(html).not.toMatch(/<(form|input|img)\b/i);
  });

  it("says so when the account was connected but not added to the campaign", async () => {
    const html = await render(CASES[2][1], "instagram", true, CASES[2][4]);
    expect(html).toContain("Not added to this UGC deal.");
    // The campaign name stays out of the visible copy (attacker-forgeable).
    expect(html.replace(/<script[\s\S]*?<\/script>/g, "")).not.toContain("Growth\"");
  });

  it("the one action is the noscript Continue button, href HTML-attribute-encoded", async () => {
    const html = await render(`${base}&error=x"><b>y`, "instagram", false);
    const noscript = /<noscript>([\s\S]*?)<\/noscript>/.exec(html)?.[1] ?? "";
    expect(noscript).toMatch(/^<a class="primary" href="[^"]*">Continue<\/a>$/);
    expect(noscript).not.toContain('"><b>');
    expect(noscript).toContain("&amp;error=");
  });

  it("keeps exactly one nonce'd script and the popup bridge", async () => {
    const html = await render(`${base}&success=youtube`, "youtube", true);
    expect(html.match(/<script/g) ?? []).toHaveLength(1);
    expect(html).toContain('<script nonce="test-nonce">');
    expect(html).toContain("window.opener.postMessage");
    expect(html).toContain("window.close()");
  });
});
