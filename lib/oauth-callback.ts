import { NextRequest, NextResponse } from "next/server";
import {
  OAUTH_TRANSPORT_COOKIE,
  readOAuthTransportCookie,
} from "@/lib/oauth-transport";
import { logOAuthFailure } from "@/lib/oauth-telemetry";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import {
  CONNECT_PAGE_CSS,
  CONNECT_PLATFORM_LABELS,
} from "@/lib/oauth-page-style";

/**
 * Origin the browser is actually on, taken from the REQUEST rather than the
 * `NEXTAUTH_URL` env constant. The popup was opened same-origin as its opener,
 * and the full-page redirect must land the user back on the same host their Lax
 * session cookie is scoped to — if `NEXTAUTH_URL` is the apex while the user is
 * on `www.`/a preview alias, using the env value bounces them to a host with no
 * session (a silent re-login) and makes the popup `postMessage` origin mismatch.
 * Falls back to `NEXTAUTH_URL` only if the request URL is somehow unparseable.
 */
function requestOrigin(req: NextRequest): string {
  try {
    return new URL(req.url).origin || process.env.NEXTAUTH_URL || "";
  } catch {
    return process.env.NEXTAUTH_URL ?? "";
  }
}

/**
 * Reduce an absolute (or already-relative) URL to its path+query+fragment so it
 * can be re-resolved against the REQUEST origin for a same-host 302. A
 * malformed value degrades to the safe accounts surface.
 */
function pathAndQueryOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    // Malformed / already-relative input. A PROTOCOL-RELATIVE value (`//host`,
    // or the `/\host` backslash variant browsers normalize to `//`) fails
    // `new URL()` without a base, then — resolved against the request origin —
    // would keep our protocol but jump to a FOREIGN host: an open redirect.
    // Only pass a value that is a single-slash same-origin path; anything else
    // collapses to the safe default.
    const safeRelative =
      url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\");
    return safeRelative ? url : ACCOUNTS_SURFACE_PATH;
  }
}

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
 * ASCII-only, symbol-free payloads the 4 non-PFM callbacks emit, so the
 * completion PAYLOAD JSON they carry is unchanged. (The surrounding popup
 * bridge itself is NOT byte-identical to the original: it now also fires a
 * telemetry sendBeacon on the opener-null branch and takes its postMessage
 * targetOrigin from the request origin rather than NEXTAUTH_URL.)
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
 * What the callback result page SAYS: a title and one short line, picked from
 * the same allow-listed slugs the payload carries. Owner, 2026-10-22: "all
 * these connection screens need to be less wordy express it in terms of ui".
 * Every line keeps "close this window" — the page usually closes itself, but
 * the Safe Browsing guard (__tests__/safe-browsing-deceptive-surface.test.ts)
 * requires readable prose outside the script, and this is the one instruction
 * that is true on every branch.
 */
function callbackOutcome(
  platform: string,
  success: boolean,
  errorReason: string | null,
  detail: string | null,
  boundElsewhere: boolean,
): { title: string; line: string; tone: "ok" | "bad" | "neutral" } {
  const label = CONNECT_PLATFORM_LABELS[platform.toLowerCase()];
  if (success) {
    return {
      title: `${label ?? "Account"} connected`,
      line: boundElsewhere
        ? "Not added to this campaign. Close this window."
        : "You can close this window.",
      tone: "ok",
    };
  }
  if (detail === "cancelled" || errorReason?.endsWith("_denied")) {
    return {
      title: "Connection cancelled",
      line: "You can close this window.",
      tone: "neutral",
    };
  }
  if (errorReason === "session_expired") {
    return {
      title: "Session expired",
      line: "Close this window, sign in, then try again.",
      tone: "bad",
    };
  }
  // Retrying cannot fix these two, so the line says what to do instead.
  if (errorReason === "account_in_use") {
    return {
      title: "Account already in use",
      line: "It's on another RippleUGC account. Close this window.",
      tone: "bad",
    };
  }
  if (errorReason === "youtube_no_channel") {
    return {
      title: "No YouTube channel found",
      line: "Create a channel first. Close this window.",
      tone: "bad",
    };
  }
  return {
    title:
      errorReason === "wrong_platform" || detail === "no_valid_accounts"
        ? `No ${label ? `${label} ` : ""}account found`
        : `Couldn't connect ${label ?? "your account"}`,
    line: "Close this window and try again.",
    tone: "bad",
  };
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
 * provider callbacks call with four args and their completion PAYLOAD stays
 * unchanged (their `boundElsewhere` key never appears). The surrounding bridge
 * did change for everyone — see the transport 302 fast-path, the request-origin
 * targetOrigin, and the opener-null telemetry beacon below.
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
  let message: string | null = null;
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
    // The WRITTEN failure sentence. The Outstand callback (and any future
    // callback) puts a real, human sentence on the redirect URL as `message`;
    // without extracting it here the popup bridge drops it on the floor and the
    // opener has nothing to show but the raw `outstand_failed` slug. Only
    // Outstand emits it today, so the conditional spreads below keep every
    // other provider's payload byte-identical.
    message = parsed.get("message");
  } catch {
    // fallbackUrl is malformed — leave errorReason / notice / detail / message null
  }
  const be =
    boundElsewhere && boundElsewhere.length > 0
      ? sanitizeBoundElsewhere(boundElsewhere)
      : [];
  // Full-page-redirect (mobile) channel: carry the outcome as allow-listed
  // query params on the fallback URL, the only channel with no opener to
  // postMessage. No-op when there is no outcome.
  const redirectUrl = be.length > 0 ? withBoundElsewhereQuery(fallbackUrl, be) : fallbackUrl;

  // ── Transport fast-path: a REAL server 302 for the full-page population ──
  // When the launcher stamped transport=redirect (mobile / popup-blocked /
  // in-app webview), the completion must NOT depend on an inline `<script>`
  // running `window.location.href` — a webview that defers inline scripts, a
  // CSP-nonce miss, or JS-disabled would strand the tab on a blank page (the
  // reported "nothing happens"). Emit a plain 303 to the surface instead. The
  // Location is resolved against the REQUEST origin so a www/apex/preview host
  // stays put, and it already carries every ?success=/?error=/?notice=/?detail=/
  // be_* param the surface reads. Cookie ABSENT ⇒ defaults to popup ⇒ the exact
  // pre-change HTML bridge below (back-compat).
  if (readOAuthTransportCookie(req) === "redirect") {
    const location = new URL(pathAndQueryOf(redirectUrl), req.url);
    const res = NextResponse.redirect(location, 303);
    res.cookies.delete(OAUTH_TRANSPORT_COOKIE);
    return res;
  }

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
      ...(message ? { message } : {}),
    }),
  );
  // safeFallback/safeOrigin carry only URLs/origins (campaign name is
  // percent-encoded inside redirectUrl, never raw markup) so their plain
  // JSON.stringify stays byte-identical for the non-PFM callbacks.
  const safeFallback = JSON.stringify(redirectUrl);
  // targetOrigin for postMessage — the REQUEST origin, not NEXTAUTH_URL, so a
  // cross-host opener (www vs apex, custom/preview domain) still receives the
  // message instead of the browser silently dropping it on an origin mismatch.
  const safeOrigin = JSON.stringify(requestOrigin(req));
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
      ...(message ? { message } : {}),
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
  // Client-only telemetry: when the popup finds NO live opener it self-navigates
  // same-tab (branch opener_null_selfnav). That population is invisible to the
  // server logger, so beacon it into the /api/telemetry/oauth 204 sink. platform
  // is always a controlled slug; double-JSON keeps it a valid, inert JS string.
  const safeBeacon = JSON.stringify(
    JSON.stringify({
      branch: "opener_null_selfnav",
      platform,
      transport: "popup",
    }),
  );
  // Visible, human-readable body copy. Without it this response is a page whose
  // ENTIRE content is an inline script that writes localStorage, postMessages an
  // opener, closes the window, or self-navigates — a blank auto-redirector, which
  // is the cloaking/redirect-kit shape Google Safe Browsing scores as deceptive.
  // Safe Browsing crawls regardless of robots.txt and X-Robots-Tag, so the
  // existing noindex on /api/* never suppressed this. Same CSS as every other
  // connect page (lib/oauth-page-style.ts); the script below is unchanged.
  const outcome = callbackOutcome(platform, success, errorReason, detail, be.length > 0);
  const icon =
    outcome.tone === "ok"
      ? `<svg class="status" viewBox="0 0 40 40" width="40" height="40" aria-hidden="true"><circle cx="20" cy="20" r="20"/><path d="M12.5 20.5l5 5L27.5 15" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`
      : `<svg class="status${outcome.tone === "bad" ? " bad" : ""}" viewBox="0 0 40 40" width="40" height="40" aria-hidden="true"><circle cx="20" cy="20" r="20"/><path d="M20 11.5v10M20 28v.5" fill="none" stroke-width="3" stroke-linecap="round"/></svg>`;
  const title = htmlAttrEncode(outcome.title);
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} - RippleUGC</title><meta name="robots" content="noindex, nofollow"><style>${CONNECT_PAGE_CSS}</style></head><body><main>${icon}<h1>${title}</h1><p class="lede">${htmlAttrEncode(outcome.line)}</p><noscript><a class="primary" href="${safeNoscriptHref}">Continue</a></noscript></main><script${nonceAttr}>
    try {
      localStorage.setItem("oauth_signal", ${JSON.stringify(storagePayload)});
    } catch(e) {}
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage(${safeData}, ${safeOrigin});
        setTimeout(function() { window.close(); }, 500);
      } else {
        try { if (navigator.sendBeacon) navigator.sendBeacon("/api/telemetry/oauth", ${safeBeacon}); } catch(e) {}
        window.location.href = ${safeFallback};
      }
    } catch(e) {
      window.location.href = ${safeFallback};
    }
  </script></body></html>`;

  // A FAILED connect is an error response, so give it an error status. An
  // anonymous crawler (no session, no OAuth params) always lands here, and a
  // 200 made every /api/oauth/*/callback a permanently crawlable HTML page —
  // three of them were in Google's flagged-URL sample. Browsers still render
  // and execute a 4xx body, so the popup bridge behaves exactly as before for
  // real users. `success` is only ever true after an authenticated, verified
  // OAuth exchange, which a crawler cannot reach.
  return new NextResponse(html, {
    status: success ? 200 : 400,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * The graceful missing-session response — the fix for the single largest
 * silent-failure surface.
 *
 * `requireSession()` returns a BARE `NextResponse.json({error:"Unauthorized"},
 * {status:401})` when the session cookie is absent (in-app webview cookie jars,
 * a 24h session expiring mid-flow, private-mode eviction). Five callbacks used
 * to `return error` verbatim, leaving the popup/tab stranded on
 * `{"error":"Unauthorized"}` — no HTML, no signal, no redirect: literally
 * "nothing happens." Only the Instagram-direct callback degraded gracefully.
 *
 * This makes every callback degrade the way Instagram already does, transport-
 * aware:
 *   - redirect transport → a real 302 to
 *     `/auth/notice?reason=session_expired&callbackUrl=<startPath>` so re-auth
 *     RESUMES the connect (the notice page links to /login carrying that same
 *     callbackUrl, which NextAuth honours), resolved against the request
 *     origin. It used to land straight on /login; that put a password form at
 *     the end of a credential-bearing OAuth URL and got the domain flagged by
 *     Google Safe Browsing.
 *   - popup transport / absent → the HTML bridge posting
 *     {success:false, errorReason:"session_expired"} to the opener (or, opener-
 *     null, self-navigating to `<base>?error=session_expired`) so the existing
 *     `session_expired` toast + retry surfaces.
 *
 * `startPath` is the original OAuth-start path (e.g.
 * `/api/oauth/instagram?campaignId=<id>&transport=redirect`). `returnBase`
 * lets a wizard connect land its visible error back in the wizard; defaults to
 * the accounts surface. Deletes pfm_return, wizard_return AND oauth_transport on exit.
 */
export function sessionExpiredResponse(
  req: NextRequest,
  platform: string,
  startPath: string,
  opts: { readonly returnBase?: string } = {},
): NextResponse {
  const transport = readOAuthTransportCookie(req);
  const clearCookies = (res: NextResponse): NextResponse => {
    res.cookies.delete("pfm_return");
    res.cookies.delete("wizard_return");
    res.cookies.delete(OAUTH_TRANSPORT_COOKIE);
    return res;
  };

  if (transport === "redirect") {
    logOAuthFailure({
      branch: "session_absent",
      platform,
      transport,
      reason: "redirect_to_login",
    });
    // /auth/notice, NOT /login (Google Safe Browsing "deceptive site"). This
    // 302 is issued FROM an OAuth callback URL carrying `code`/`state`, so
    // landing it on a page with email + password fields is precisely the
    // phishing-kit shape the classifier flags. /auth/notice carries no form —
    // it explains the expiry and LINKS to /login with the same callbackUrl, so
    // re-auth still RESUMES the connect (one extra click, capability intact).
    // startPath is already relative by construction; never an absolute URL.
    const noticeUrl = new URL(
      `/auth/notice?reason=session_expired&callbackUrl=${encodeURIComponent(startPath)}`,
      req.url,
    );
    return clearCookies(NextResponse.redirect(noticeUrl, 302));
  }

  logOAuthFailure({ branch: "session_absent", platform, transport });
  const base = opts.returnBase ?? ACCOUNTS_SURFACE_PATH;
  const sep = base.includes("?") ? "&" : "?";
  // popupCloseOrRedirect re-reads the transport cookie; transport is popup/absent
  // here, so it renders the HTML bridge (toast the opener, or opener-null self-
  // navigate to the visible ?error=session_expired). Origin from the request.
  return clearCookies(
    popupCloseOrRedirect(
      req,
      `${requestOrigin(req)}${base}${sep}error=session_expired`,
      platform,
      false,
    ),
  );
}
