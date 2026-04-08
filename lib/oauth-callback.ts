import { NextResponse } from "next/server";

/**
 * If the OAuth callback was opened in a popup, render an HTML page that
 * notifies the opener via postMessage and closes itself.
 * If opened as a normal redirect, fall back to a standard redirect.
 */
export function popupCloseOrRedirect(
  fallbackUrl: string,
  platform: string,
  success: boolean,
): NextResponse {
  const safeData = JSON.stringify({ type: "oauth_complete", platform, success });
  const safeFallback = JSON.stringify(fallbackUrl);
  const safeOrigin = JSON.stringify(process.env.NEXTAUTH_URL ?? "");
  // Also write to localStorage so the parent can detect completion even if
  // window.opener is broken (common after cross-origin OAuth redirects).
  const storagePayload = JSON.stringify({ type: "oauth_complete", platform, success, ts: Date.now() });
  const html = `<!DOCTYPE html><html><body><script>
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
  </script><noscript><a href="${encodeURI(fallbackUrl)}">Click here to continue</a></noscript></body></html>`;

  return new NextResponse(html, {
    headers: { "Content-Type": "text/html" },
  });
}
