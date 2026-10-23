/**
 * oauth-webview — in-app-webview detection + the "open in your browser"
 * interstitial.
 *
 * Instagram / TikTok / Facebook in-app browsers and Android WebViews routinely
 * break third-party OAuth (Google returns 403 disallowed_useragent; Meta/TikTok
 * mishandle the cross-site cookie/redirect dance), which is a large slice of the
 * "login does nothing" reports. Rather than dead-ending in the provider, the
 * start route intercepts a known in-app webview and shows an ACTIONABLE page:
 * open in the real browser, with a "Continue anyway" escape hatch so a webview
 * that DOES permit the flow is never hard-blocked.
 */
import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import {
  detectInAppWebview,
  providerBlocksWebview,
  webviewOpenInBrowserInterstitial,
  WEBVIEW_ACK_PARAM,
} from "@/lib/oauth-webview";

const INSTAGRAM_WEBVIEW =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 331.0.0.0";
const TIKTOK_WEBVIEW =
  "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36 musical_ly_2023 BytedanceWebview/d8a21c";
const FB_WEBVIEW =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit/605.1.15 [FBAN/FBIOS;FBAV/450.0.0]";
const ANDROID_WV =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36";
const IOS_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const DESKTOP_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

describe("detectInAppWebview", () => {
  it.each([
    ["Instagram", INSTAGRAM_WEBVIEW],
    ["TikTok/Bytedance", TIKTOK_WEBVIEW],
    ["Facebook (FBAN/FBAV)", FB_WEBVIEW],
    ["Android generic ; wv", ANDROID_WV],
  ])("detects the %s in-app webview", (_label, ua) => {
    expect(detectInAppWebview(ua)).toBe(true);
  });

  it.each([
    ["iOS Safari (real browser)", IOS_SAFARI],
    ["desktop Chrome", DESKTOP_CHROME],
    ["Android Chrome (real browser)", ANDROID_CHROME],
  ])("does NOT flag %s", (_label, ua) => {
    expect(detectInAppWebview(ua)).toBe(false);
  });

  it("is null/empty safe", () => {
    expect(detectInAppWebview(null)).toBe(false);
    expect(detectInAppWebview(undefined)).toBe(false);
    expect(detectInAppWebview("")).toBe(false);
  });

  it("detects the LINE app on a word boundary (Line/<version>)", () => {
    expect(
      detectInAppWebview(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Line/13.5.0",
      ),
    ).toBe(true);
  });

  it("does NOT flag ordinary UAs that merely contain 'online/' (boundary, not substring)", () => {
    expect(
      detectInAppWebview(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) SomeShoppingOnline/2.0 Safari/537.36",
      ),
    ).toBe(false);
  });
});

describe("providerBlocksWebview", () => {
  it.each(["instagram", "tiktok", "youtube", "facebook", "google-drive"])(
    "returns true for social provider %s",
    (p) => {
      expect(providerBlocksWebview(p)).toBe(true);
    },
  );
  it("is case-insensitive", () => {
    expect(providerBlocksWebview("INSTAGRAM")).toBe(true);
  });
  it("returns false for an unknown provider", () => {
    expect(providerBlocksWebview("slack")).toBe(false);
  });
});

describe("webviewOpenInBrowserInterstitial", () => {
  function req(url = "https://app.example.com/api/oauth/instagram?campaignId=c1&transport=redirect"): NextRequest {
    return new NextRequest(url, {
      headers: { "user-agent": INSTAGRAM_WEBVIEW },
    });
  }

  it("renders an HTML page (not a provider redirect) with open-in-browser guidance", async () => {
    const res = webviewOpenInBrowserInterstitial(req(), "instagram");
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("location")).toBeNull();
    const body = await res.text();
    expect(body.toLowerCase()).toContain("browser");
  });

  it("offers a Continue-anyway escape hatch that re-hits the same route with the ack param", async () => {
    const res = webviewOpenInBrowserInterstitial(req(), "instagram");
    const body = await res.text();
    expect(body).toContain(`${WEBVIEW_ACK_PARAM}=1`);
    // The original params survive on the continue link (campaignId + transport).
    expect(body).toContain("campaignId=c1");
    expect(body).toContain("transport=redirect");
  });

  it("does not run inline script (CSP-safe: no <script>)", async () => {
    const res = webviewOpenInBrowserInterstitial(req(), "instagram");
    const body = await res.text();
    expect(body).not.toContain("<script");
  });

  it("copy-link is the logged-in accounts surface, never the OAuth-start URL", async () => {
    // Pasting /api/oauth/... into Safari with no session is a raw JSON 401.
    const res = webviewOpenInBrowserInterstitial(req(), "instagram");
    const body = await res.text();
    const code = /<code>([\s\S]*?)<\/code>/.exec(body)?.[1] ?? "";
    expect(code).not.toContain("/api/oauth/");
    expect(code).toContain(ACCOUNTS_SURFACE_PATH);
    expect(code).not.toContain("/accounts");
    // Continue anyway still re-hits THIS start route — that escape hatch is
    // for webviews that CAN finish OAuth. Do not confuse it with the paste URL.
    expect(body).toContain("/api/oauth/instagram");
    expect(body).toContain(`${WEBVIEW_ACK_PARAM}=1`);
  });
});

/** Text a user sees before opening any <details>: <summary> labels count,
 * disclosure bodies and tags do not. */
function visibleWords(html: string): string[] {
  const body = /<body>([\s\S]*)<\/body>/.exec(html)?.[1] ?? "";
  return body
    .replace(/<details>\s*<summary>([\s\S]*?)<\/summary>[\s\S]*?<\/details>/g, " $1 ")
    .replace(/<[^>]+>/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function detailsRow(html: string, label: string): string | null {
  const re = new RegExp(
    `<details>\\s*<summary>${label.replace(/[?]/g, "\\?")}</summary>([\\s\\S]*?)</details>`,
  );
  return re.exec(html)?.[1] ?? null;
}

describe("webviewOpenInBrowserInterstitial — less wordy, in terms of UI", () => {
  const reqFor = (platform: string, ua: string) =>
    new NextRequest(
      `https://app.example.com/api/oauth/${platform}?campaignId=c1&transport=redirect`,
      { headers: { "user-agent": ua } },
    );

  it.each([
    ["instagram", "Instagram", INSTAGRAM_WEBVIEW],
    ["tiktok", "TikTok", TIKTOK_WEBVIEW],
  ])("%s: title, one line, three steps, under 30 visible words", async (platform, label, ua) => {
    const html = await webviewOpenInBrowserInterstitial(reqFor(platform, ua), platform).text();
    expect(/<h1>([\s\S]*?)<\/h1>/.exec(html)?.[1]).toBe("Open in your browser");
    expect(html).toContain(`<p class="lede">${label} can't connect inside this app.</p>`);
    expect(html.match(/<li>/g) ?? []).toHaveLength(3);
    expect(visibleWords(html).length).toBeLessThanOrEqual(30);
    expect(html).toContain("prefers-color-scheme: dark");
    expect(html).not.toMatch(/<(form|input|img|script)\b/i);
  });

  it("shows Continue anyway as the one visible button; the copy link sits behind a closed row", async () => {
    const html = await webviewOpenInBrowserInterstitial(reqFor("instagram", INSTAGRAM_WEBVIEW), "instagram").text();
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
    expect(detailsRow(html, "Copy the link instead")).toMatch(new RegExp(`<code>https?://[^<]+${ACCOUNTS_SURFACE_PATH.replace(/[?]/g, "\\?")}</code>`));
    // Exactly one button, outside every <details> row, so it shows without a tap.
    const outsideRows = html.replace(/<details>[\s\S]*?<\/details>/g, "");
    const buttons = html.match(/<a\b/g) ?? [];
    expect(buttons).toHaveLength(1);
    expect(outsideRows).toMatch(
      new RegExp(`<a class="secondary wide" href="[^"]*${WEBVIEW_ACK_PARAM}=1">Continue anyway</a>`),
    );
  });

  it("HTML-encodes the continue href (no attribute breakout)", async () => {
    const res = webviewOpenInBrowserInterstitial(
      new NextRequest(`https://app.example.com/api/oauth/instagram?campaignId=c1&x='"><b>`, {
        headers: { "user-agent": INSTAGRAM_WEBVIEW },
      }),
      "instagram",
    );
    const html = await res.text();
    expect(html).not.toContain('"><b>');
    expect(html).toContain("&amp;");
  });
});
