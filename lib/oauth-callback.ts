import { NextRequest, NextResponse } from "next/server";

/** HTML-attribute-encode a string — safe for use inside `href="..."`. */
function htmlAttrEncode(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * If the OAuth callback was opened in a popup, render an HTML page that
 * notifies the opener via postMessage and closes itself.
 * If opened as a normal redirect, fall back to a standard redirect.
 *
 * `errorReason` is extracted from the fallbackUrl's `error` query param so
 * the parent window can show a specific toast (instead of the popup
 * silently closing on failure).
 *
 * The inline `<script>` carries the per-request CSP nonce — read from the
 * `x-nonce` request header middleware.ts injects. Without it the nonce-based
 * CSP, which no longer allows `'unsafe-inline'`, blocks the script and the
 * popup never signals the opener or closes (audit codex review). The nonce
 * is read from the passed `req` rather than `next/headers` so the helper
 * works in any context (and stays unit-testable).
 */
export function popupCloseOrRedirect(
  req: NextRequest,
  fallbackUrl: string,
  platform: string,
  success: boolean,
): NextResponse {
  // Extract `error` query param from fallbackUrl so the popup can pass it
  // through to the parent — otherwise OAuth failures vanish silently.
  let errorReason: string | null = null;
  try {
    errorReason = new URL(fallbackUrl).searchParams.get("error");
  } catch {
    // fallbackUrl is malformed — leave errorReason null
  }
  const safeData = JSON.stringify({
    type: "oauth_complete",
    platform,
    success,
    errorReason,
  });
  const safeFallback = JSON.stringify(fallbackUrl);
  const safeOrigin = JSON.stringify(process.env.NEXTAUTH_URL ?? "");
  // Also write to localStorage so the parent can detect completion even if
  // window.opener is broken (common after cross-origin OAuth redirects).
  const storagePayload = JSON.stringify({
    type: "oauth_complete",
    platform,
    success,
    errorReason,
    ts: Date.now(),
  });
  // The noscript anchor must HTML-attribute-encode the URL — encodeURI does
  // NOT escape `"`, so a crafted state/campaignId could break out of the
  // href attribute and inject HTML.
  const safeNoscriptHref = htmlAttrEncode(encodeURI(fallbackUrl));
  // Read the per-request CSP nonce. HTML-attribute-encode it defensively
  // (the value is a base64 UUID, so already safe).
  const nonce = req.headers.get("x-nonce") ?? "";
  const nonceAttr = nonce ? ` nonce="${htmlAttrEncode(nonce)}"` : "";
  const html = `<!DOCTYPE html><html><body><script${nonceAttr}>
    try {
      localStorage.setItem("oauth_signal", ${JSON.stringify(storagePayload)});
    } catch(e) {}
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage(${safeData}, ${safeOrigin});
        setTimeout(function() { window.close(); }, 500);
      } else {
        window.location.href = ${safeFallback};
      }
    } catch(e) {
      window.location.href = ${safeFallback};
    }
  </script><noscript><a href="${safeNoscriptHref}">Click here to continue</a></noscript></body></html>`;

  return new NextResponse(html, {
    headers: { "Content-Type": "text/html" },
  });
}
