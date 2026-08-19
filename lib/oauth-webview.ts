/**
 * In-app-webview detection + the "open in your browser" interstitial.
 *
 * Instagram / TikTok / Facebook in-app browsers and Android WebViews routinely
 * break third-party OAuth: Google returns `403 disallowed_useragent`, and
 * Meta/TikTok in-app browsers mishandle the cross-site cookie/redirect dance
 * (isolated/ephemeral cookie jars, severed openers). Creators frequently open
 * connect links INSIDE those apps, so this is a large slice of "login does
 * nothing." Rather than dead-ending in the provider (an opaque 403 or a blank),
 * the OAuth-start route intercepts a known in-app webview and shows an
 * ACTIONABLE page — open in the real browser — with a "Continue anyway" escape
 * hatch so a webview that DOES permit the flow is never hard-blocked.
 */
import { NextRequest, NextResponse } from "next/server";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

/** Query flag the interstitial's "Continue anyway" link sets to bypass the
 * guard on the next hit — so detection can never become a hard wall. */
export const WEBVIEW_ACK_PARAM = "webview_ack";

/**
 * Known in-app-webview UA tokens (lower-cased match). These embedded browsers
 * break third-party OAuth. Kept intentionally specific — real mobile browsers
 * (iOS Safari, Android Chrome) must NOT match, or we'd add friction to the
 * working mobile-redirect path.
 */
const IN_APP_WEBVIEW_TOKENS: readonly string[] = [
  "instagram",
  "fban",
  "fbav",
  "fb_iab",
  "fbios",
  "musical_ly",
  "bytedance",
  "tiktok",
  "aweme",
  "snapchat",
  "pinterest",
  "kakaotalk",
];

/**
 * Tokens that need a WORD boundary to avoid false positives — `line/` is a
 * substring of the common `online/` fragment, so a plain `includes("line/")`
 * would flag ordinary browsers. `\bline\/` only matches the LINE app's
 * `Line/<version>` token (no boundary sits inside "online").
 */
const IN_APP_WEBVIEW_BOUNDARY_RE = /\bline\//;

export function detectInAppWebview(ua: string | null | undefined): boolean {
  if (!ua) return false;
  const lower = ua.toLowerCase();
  if (IN_APP_WEBVIEW_TOKENS.some((t) => lower.includes(t))) return true;
  if (IN_APP_WEBVIEW_BOUNDARY_RE.test(lower)) return true;
  // Generic Android WebView marker: a `; wv` token in the platform section.
  if (/;\s*wv\b/.test(lower)) return true;
  return false;
}

/** Whether embedded-webview OAuth is unreliable for this platform (all the
 * social connects + the Google-Drive picker route through providers that block
 * or mishandle in-app webviews). */
export function providerBlocksWebview(platform: string): boolean {
  return [
    "instagram",
    "tiktok",
    "youtube",
    "facebook",
    "google-drive",
  ].includes(platform.toLowerCase());
}

const PLATFORM_LABELS: Record<string, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  facebook: "Facebook",
  "google-drive": "Google Drive",
};

/** HTML-attribute-encode — safe inside `href="..."` / text. */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * The "open in your browser to connect" page. Pure HTML (no inline script, so
 * it is CSP-safe with no nonce dependency). Shows the connect URL to copy and a
 * "Continue anyway" link that re-hits the SAME start route with
 * `webview_ack=1`, preserving every existing param (campaignId / returnUrl /
 * transport / pfm_confirm_account). Styled like `pfmAccountChoiceInterstitial`.
 */
export function webviewOpenInBrowserInterstitial(
  req: NextRequest,
  platform: string,
): NextResponse {
  const label = PLATFORM_LABELS[platform.toLowerCase()] ?? "your account";

  const continueUrl = new URL(req.url);
  continueUrl.searchParams.set(WEBVIEW_ACK_PARAM, "1");
  const continueHref = `${continueUrl.pathname}${continueUrl.search}`;

  // THE COPYABLE URL IS THE IN-APP SURFACE, NOT THE OAUTH-START URL. A real
  // browser paste of req.url (this start route) with no session hits
  // requireSession() and returns a bare `{"error":"Unauthorized"}` 401.
  // `/posts/create?accounts=1` is a logged-in page: middleware sends an
  // unauthenticated paste to /login with callbackUrl back here, then the
  // accounts modal is waiting with a working Connect button.
  const origin =
    process.env.NEXTAUTH_URL?.replace(/\/+$/, "") || continueUrl.origin;
  const pasteUrl = `${origin}${ACCOUNTS_SURFACE_PATH}`;

  return new NextResponse(
    `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Open in your browser to connect</title>
    <style>
      body { font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; padding: 32px; color: #111827; background: #fff; }
      main { max-width: 440px; margin: 0 auto; }
      h1 { font-size: 20px; line-height: 1.25; margin: 0 0 12px; }
      p { font-size: 14px; line-height: 1.5; color: #4b5563; margin: 0 0 16px; }
      code { display: block; word-break: break-all; user-select: all; -webkit-user-select: all; font-size: 12px; background: #f3f4f6; color: #111827; padding: 12px; border-radius: 8px; margin: 0 0 20px; }
      .primary { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 16px; border-radius: 8px; background: #111827; color: #fff; text-decoration: none; font-size: 14px; font-weight: 600; }
      .secondary { display: inline-block; margin-top: 16px; font-size: 13px; color: #6b7280; }
      @media (prefers-color-scheme: dark) {
        body { background: #0b0b0c; color: #f4f4f5; }
        p { color: #a1a1aa; }
        code { background: #18181b; color: #f4f4f5; }
        .primary { background: #f4f4f5; color: #0b0b0c; }
        .secondary { color: #a1a1aa; }
      }
    </style>
  </head>
  <body>
    <main>
      <h1>Open in your browser to connect ${esc(label)}</h1>
      <p>Instagram, TikTok and Google block account connections inside in-app browsers. Tap the ••• menu and choose &quot;Open in Safari&quot; (iPhone) or &quot;Open in Chrome&quot; (Android), then start Connect again.</p>
      <p>Or copy this link and paste it into your browser:</p>
      <code>${esc(pasteUrl)}</code>
      <a class="primary" href="${esc(continueHref)}">Continue anyway</a>
      <div class="secondary">Only continue here if your in-app browser lets you finish signing in.</div>
    </main>
  </body>
</html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    },
  );
}
