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
 * Make a JSON string safe to embed verbatim inside an inline `<script>`.
 *
 * JSON.stringify does NOT escape `<`, `>`, `&`, or the JS line separators
 * U+2028/U+2029, so a value carrying `</script>` would break out of the
 * script element (and `<!--` could start an HTML comment). Escaping those
 * to their `\uXXXX` forms keeps the output valid JSON (JS parses `<`
 * back to `<`) while making script-tag breakout impossible. No-op for the
 * ASCII-only, symbol-free payloads the 4 non-PFM callbacks emit, so their
 * rendered HTML stays byte-identical.
 */
function encodeForScript(json: string): string {
  return json
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * A "connect target could not be attached" outcome threaded from the OAuth
 * callback's authoritative server-side reconcile to the opener. Structurally
 * mirrors `BoundElsewhereOutcome` (lib/providers/pfm-reconcile.ts) but kept
 * local so this helper stays free of the heavy reconcile module graph.
 */
export interface BoundElsewhereSignal {
  readonly platform: string;
  readonly campaignId: string;
  readonly campaignName: string | null;
  readonly reason?: "bound_elsewhere" | "slot_occupied";
}

const MAX_BE_ITEMS = 8;
const MAX_PLATFORM_LEN = 32;
const MAX_CAMPAIGN_ID_LEN = 128;
const MAX_CAMPAIGN_NAME_LEN = 200;

/**
 * Allow-list + length-cap every field of each outcome before it crosses a
 * channel (postMessage / localStorage / redirect URL). The client re-normalizes
 * through `parseBoundElsewhere` regardless — this is defense in depth so an
 * oversized/unexpected value can never bloat the payload or the URL.
 */
function sanitizeBoundElsewhere(
  items: readonly BoundElsewhereSignal[],
): BoundElsewhereSignal[] {
  return items.slice(0, MAX_BE_ITEMS).map((b) => ({
    platform: String(b.platform).slice(0, MAX_PLATFORM_LEN),
    campaignId: String(b.campaignId).slice(0, MAX_CAMPAIGN_ID_LEN),
    campaignName:
      b.campaignName == null
        ? null
        : String(b.campaignName).slice(0, MAX_CAMPAIGN_NAME_LEN),
    reason: b.reason === "slot_occupied" ? "slot_occupied" : "bound_elsewhere",
  }));
}

/**
 * Append the first bound-elsewhere outcome to the full-page-redirect fallback
 * URL as allow-listed query params (be_platform / be_campaignId /
 * be_campaignName / be_reason). This is the ONLY channel available on the
 * mobile redirect path, where there is no opener to postMessage. URLSearchParams
 * percent-encodes every value, so no raw markup can reach the URL; the client
 * parses these back through `parseBoundElsewhere` normalization and renders the
 * (attacker-forgeable) campaign name only ever as inert React text.
 */
function withBoundElsewhereQuery(
  fallbackUrl: string,
  be: readonly BoundElsewhereSignal[],
): string {
  const primary = be[0];
  if (!primary) return fallbackUrl;
  try {
    const u = new URL(fallbackUrl);
    u.searchParams.set("be_platform", primary.platform);
    u.searchParams.set("be_campaignId", primary.campaignId);
    if (primary.campaignName != null) {
      u.searchParams.set("be_campaignName", primary.campaignName);
    }
    u.searchParams.set("be_reason", primary.reason ?? "bound_elsewhere");
    return u.toString();
  } catch {
    // fallbackUrl is malformed — leave it untouched.
    return fallbackUrl;
  }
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
 *
 * `boundElsewhere` (optional, STRICTLY ADDITIVE) carries the authoritative
 * server-side reconcile's "couldn't attach" outcomes so the opener can render
 * an explicit state instead of an unexplained empty one. The `slot_occupied`
 * outcome is NON-idempotent — producing it also orphans the row, so the
 * client's later poll can't re-derive it — which is exactly why it must ride
 * the completion signal here. Only the PFM callback passes it; the other four
 * provider callbacks call with four args and their rendered HTML is unchanged.
 */
export function popupCloseOrRedirect(
  req: NextRequest,
  fallbackUrl: string,
  platform: string,
  success: boolean,
  boundElsewhere?: readonly BoundElsewhereSignal[],
): NextResponse {
  // Extract `error` query param from fallbackUrl so the popup can pass it
  // through to the parent — otherwise OAuth failures vanish silently. Read
  // from the ORIGINAL url (before any be_* params are appended below).
  let errorReason: string | null = null;
  let notice: string | null = null;
  let detail: string | null = null;
  try {
    const parsed = new URL(fallbackUrl).searchParams;
    errorReason = parsed.get("error");
    // A SUCCESS notice (e.g. trial_recycled plan downgrade) rides the completion
    // signal so a popup opener sees it too — the redirect-only fallbackUrl is
    // never navigated on the popup path, so without this the opener never learns
    // of the downgrade (D2). Extracted here exactly like errorReason.
    notice = parsed.get("notice");
    // A bounded, allow-listed FAILURE detail slug (e.g. "no_valid_accounts",
    // "cancelled") — set only by the Post-For-Me callback's failure paths
    // (lib/oauth-pfm-return.ts's mapPfmFailureDetail). Never raw upstream
    // text; extracted exactly like notice/errorReason.
    detail = parsed.get("detail");
  } catch {
    // fallbackUrl is malformed — leave errorReason / notice / detail null
  }
  const be =
    boundElsewhere && boundElsewhere.length > 0
      ? sanitizeBoundElsewhere(boundElsewhere)
      : [];
  // Full-page-redirect (mobile) channel: carry the outcome as allow-listed
  // query params on the fallback URL, the only channel with no opener to
  // postMessage. No-op when there is no outcome.
  const redirectUrl = be.length > 0 ? withBoundElsewhereQuery(fallbackUrl, be) : fallbackUrl;
  // postMessage + localStorage carry the STRUCTURED outcome array. Both embed
  // a (possibly attacker-influenced) campaign name inside the inline script,
  // so both go through `encodeForScript` to make `</script>` breakout
  // impossible. The conditional spread keeps the no-outcome payload
  // byte-identical to the pre-change shape (the 4 other providers).
  const safeData = encodeForScript(
    JSON.stringify({
      type: "oauth_complete",
      platform,
      success,
      errorReason,
      ...(be.length > 0 ? { boundElsewhere: be } : {}),
      // Conditional spread keeps the no-notice payload byte-identical to the
      // pre-change shape (every non-recycled connect on all providers).
      ...(notice ? { notice } : {}),
      // Conditional spread keeps every non-PFM-failure payload byte-identical
      // (only the PFM callback's failure redirects ever carry a detail param).
      ...(detail ? { detail } : {}),
    }),
  );
  // safeFallback/safeOrigin carry only URLs/origins (campaign name is
  // percent-encoded inside redirectUrl, never raw markup) so their plain
  // JSON.stringify stays byte-identical for the non-PFM callbacks.
  const safeFallback = JSON.stringify(redirectUrl);
  const safeOrigin = JSON.stringify(process.env.NEXTAUTH_URL ?? "");
  // Also write to localStorage so the parent can detect completion even if
  // window.opener is broken (common after cross-origin OAuth redirects).
  const storagePayload = encodeForScript(
    JSON.stringify({
      type: "oauth_complete",
      platform,
      success,
      errorReason,
      ts: Date.now(),
      ...(be.length > 0 ? { boundElsewhere: be } : {}),
      ...(notice ? { notice } : {}),
      ...(detail ? { detail } : {}),
    }),
  );
  // The noscript anchor must HTML-attribute-encode the URL — encodeURI does
  // NOT escape `"`, so a crafted state/campaignId could break out of the
  // href attribute and inject HTML.
  const safeNoscriptHref = htmlAttrEncode(encodeURI(redirectUrl));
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
