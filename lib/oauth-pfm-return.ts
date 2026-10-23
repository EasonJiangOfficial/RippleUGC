/**
 * PFM connect — return-destination cookie + shared OAuth helpers.
 *
 * Post for Me is a "Quickstart" project, which means PFM REJECTS the
 * per-request `redirect_url_override` (HTTP 400) — it only ever redirects
 * to the single static "Project Redirect URL" set on the PFM dashboard.
 *
 * That static URL points at /api/oauth/post-for-me/callback and carries
 * NO query params, so the callback can't tell which platform was
 * connected or which campaign the user started from.
 *
 * Fix: at OAuth-start time we drop a short-lived cookie recording the
 * platform + campaign. The cookie is SameSite=Lax so it survives the
 * top-level redirect back from app.postforme.dev, and the callback reads
 * it to (a) attach the account to the right campaign and (b) send the
 * user back where they started.
 */
import { NextResponse, type NextRequest } from "next/server";
import type { Platform } from "@prisma/client";
import { resolvePfmInstagramConnectionType } from "@/lib/providers/pfm-instagram-connection";
import {
  ACCOUNTS_SURFACE_PATH,
  ACCOUNTS_SURFACE_PATHNAME,
} from "@/lib/accounts-surface";
import {
  OAUTH_TRANSPORT_PARAM,
  normalizeTransport,
  type OAuthTransport,
} from "@/lib/oauth-transport";

const COOKIE = "pfm_return";
const MAX_AGE_SECONDS = 900; // 15 min — ample for an OAuth round-trip

export const PFM_CONFIRM_PARAM = "pfm_confirm_account";

export interface PfmReturn {
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";
  /** Campaign the connect was started from, or null for the /accounts page. */
  campaignId: string | null;
  /**
   * Where to send the browser back to after an ACCOUNT-LEVEL connect (no
   * campaignId) completes as a full-page redirect. Used by the join wizard's
   * inline connect (step 5): the same-tab OAuth round-trip must land back on
   * /campaigns/join?master=<id>, not the default /accounts. VALIDATED against
   * a strict allow-list (safeWizardReturnUrl) at BOTH set-time and read-time —
   * never an open redirect. Absent/invalid ⇒ the default /accounts return.
   * Ignored entirely when campaignId is set (the callback returns to the
   * campaign page in that case).
   */
  returnUrl?: string | null;
}

/**
 * Allow-list a wizard return destination. UNLIKE {@link safePfmReturnUrl}
 * (which permits ANY relative path and only blocks open-redirect vectors),
 * this restricts the target to the EXACT paths the account-level connect flow
 * is allowed to resume into — today the accounts surface
 * ({@link ACCOUNTS_SURFACE_PATHNAME}, i.e. `/posts/create`) and
 * `/campaigns/join`. Any
 * other value (including a valid but off-list in-app path) resolves to null so
 * the caller falls back to the default return, and every open-redirect shape
 * (`//evil.com`, `https://…`, `@evil.com`, backslash tricks) is rejected.
 *
 * Query string + fragment are preserved for allow-listed paths (the join
 * wizard needs its `?master=<id>` to reopen the right campaign); only the PATH
 * is matched against the allow-list. Returns the trimmed value, or null.
 */
export function safeWizardReturnUrl(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("://") ||
    trimmed.includes("@") ||
    trimmed.includes("\\")
  ) {
    return null;
  }
  // Match ONLY the path against the allow-list; keep query/fragment intact.
  //
  // ⚠️ The accounts entry is the PATHNAME (`/posts/create`), NOT the full
  // ACCOUNTS_SURFACE_PATH (`/posts/create?accounts=1`) — this set is compared
  // against `path`, which has already had its query stripped. Getting that
  // wrong makes this return null for the very target the OAuth routes now
  // send, the caller falls back to its default, and BOTH the tests and the
  // type-checker stay green while a reviewer connecting from inside the join
  // wizard silently lands on the wrong page.
  const path = trimmed.split(/[?#]/, 1)[0];
  const ALLOWED_PATHS = new Set([
    ACCOUNTS_SURFACE_PATHNAME,
    "/campaigns/join",
  ]);
  return ALLOWED_PATHS.has(path) ? trimmed : null;
}

/**
 * The DIRECT (reviewer) OAuth providers (META_DIRECT / TIKTOK_DIRECT /
 * YOUTUBE_DIRECT) don't use the pfm_return cookie — their return destination is
 * derived from the OAuth `state` (campaignId) and defaults to /accounts for an
 * account-level connect. The join wizard's inline connect is account-level, so
 * without this a reviewer's SAME-TAB (mobile / popup-blocked) direct connect
 * lands on /accounts instead of back in the wizard (P2-1).
 *
 * This tiny cookie carries ONLY the validated wizard return path across the
 * direct round-trip. It is validated with the SAME strict allow-list
 * (safeWizardReturnUrl) at BOTH set-time and read-time, so it can never become
 * an open redirect. Set only for account-level connects that requested a wizard
 * return; read by the direct callbacks' success redirect.
 */
const WIZARD_RETURN_COOKIE = "wizard_return";

export function setWizardReturnCookie(
  res: NextResponse,
  returnUrl: string | null | undefined,
): void {
  const safe = safeWizardReturnUrl(returnUrl);
  if (!safe) return; // nothing valid to persist
  res.cookies.set(WIZARD_RETURN_COOKIE, safe, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
}

/** Read + RE-VALIDATE the wizard return cookie (null when absent/off-list). */
export function readWizardReturnCookie(req: NextRequest): string | null {
  return safeWizardReturnUrl(req.cookies.get(WIZARD_RETURN_COOKIE)?.value);
}

const VALID_PFM_RETURN_PLATFORMS: ReadonlyArray<PfmReturn["platform"]> = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];

const PFM_PLATFORM_LABELS: Record<
  "INSTAGRAM" | "TIKTOK" | "YOUTUBE",
  string
> = {
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
};

export function setPfmReturnCookie(res: NextResponse, data: PfmReturn): void {
  // Persist only an ALLOW-LISTED returnUrl — a bad value is dropped here so the
  // cookie can never carry an open-redirect target even if a caller forgot to
  // pre-validate (defense in depth; the reader re-validates too).
  const returnUrl = safeWizardReturnUrl(data.returnUrl);
  const payload: PfmReturn = {
    platform: data.platform,
    campaignId: data.campaignId,
    ...(returnUrl ? { returnUrl } : {}),
  };
  res.cookies.set(COOKIE, JSON.stringify(payload), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
}

export function readPfmReturnCookie(req: NextRequest): PfmReturn | null {
  const raw = req.cookies.get(COOKIE)?.value;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PfmReturn>;
    if (
      parsed.platform !== undefined &&
      VALID_PFM_RETURN_PLATFORMS.includes(parsed.platform) &&
      (parsed.campaignId === null || typeof parsed.campaignId === "string")
    ) {
      // Re-validate the returnUrl on the way out — the cookie is attacker-
      // writable in principle, so an off-allow-list / open-redirect value is
      // dropped (platform + campaignId still round-trip).
      const returnUrl = safeWizardReturnUrl(parsed.returnUrl);
      return {
        platform: parsed.platform,
        campaignId: parsed.campaignId,
        ...(returnUrl ? { returnUrl } : {}),
      };
    }
  } catch {
    /* malformed cookie — ignore */
  }
  return null;
}

/** HTML-encode — safe inside `href="…"` and as text. Lifted verbatim from
 * lib/oauth-webview.ts so both interstitials escape identically. EVERY
 * interpolated value in the HTML below must go through this. */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Interstitial shown before PFM OAuth — warns about browser session account
 * bleed.
 *
 * TRANSPORT-AWARE. The copy used to say "close this popup" and "this opens in
 * a new window or tab" UNCONDITIONALLY, which is simply wrong on the same-tab
 * path (mobile, and desktop with popups blocked) — it instructs the user to
 * close a popup that does not exist, and promises a window that will never
 * open. Two of the largest connect populations were being given instructions
 * for the other one's flow.
 *
 * The transport is read from the QUERY, NOT `readOAuthTransportCookie`: this
 * function returns ~20 lines BEFORE the start route calls
 * `setOAuthTransportCookie`, so at interstitial time the cookie does not exist
 * and the cookie reader would silently return the "popup" default forever. The
 * launcher stamps `?transport=` on both branches (lib/oauth-popup.ts), and the
 * blocked-popup fallback re-stamps `transport=redirect` on its second
 * navigation, so the param is correct on the same-tab path too.
 *
 * `opts` is OPTIONAL so no call site breaks silently — but every call site
 * passes it explicitly, because an optional arg means tsc will NOT flag a
 * route someone forgot, and a forgotten route keeps the wrong copy in silence.
 * Default stays "popup", so an unstamped legacy hit renders the popup copy.
 */
export function pfmAccountChoiceInterstitial(
  req: NextRequest,
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE",
  opts: {
    readonly transport?: OAuthTransport;
    /**
     * The OWNERSHIP-VALIDATED campaign id, never the raw `?campaignId=` param
     * off `req.url` — it is interpolated into the recovery URL below.
     */
    readonly campaignId?: string | null;
  } = {},
): NextResponse {
  const label = PFM_PLATFORM_LABELS[platform];
  const continueUrl = new URL(req.url);
  continueUrl.searchParams.set(PFM_CONFIRM_PARAM, "1");
  const href = `${continueUrl.pathname}${continueUrl.search}`.replaceAll(
    "&",
    "&amp;",
  );

  const transport =
    opts.transport ??
    normalizeTransport(continueUrl.searchParams.get(OAUTH_TRANSPORT_PARAM));
  const isPopup = transport === "popup";

  // PRESENTATION (owner, 2026-10-22: "way too wordy, express this in terms of
  // ui"). Above the fold: title, one line, the Instagram checklist, the button,
  // one transport hint. Everything situational sits behind closed <details>
  // rows — native disclosure, because this page has no CSP nonce for inline
  // JS. No inputs, no forms, no brand logos: this is served from /api/oauth and
  // Google Safe Browsing has flagged HTML served from there as deceptive.
  // Users don't know Post for Me, so the copy never names it.

  // Where the user ends up after authorizing, per transport.
  const hint = isPopup
    ? `Finish here, then return to RippleUGC.`
    : `You'll return to RippleUGC when done.`;

  // "Wrong account?" for non-Instagram platforms — the switch instruction, per
  // transport (there is no popup to close on the same-tab path). The private
  // window is the only way to add a SECOND account while the first is still
  // signed in, so it stays in the copy for every platform.
  const switchAdvice = isPopup
    ? `Close this popup, switch accounts or use a private window, then connect again.`
    : `Switch accounts in this tab or use a private window, then connect again.`;

  // INSTAGRAM-only: Meta's account picker silently shows nothing for
  // ineligible accounts, with no error explaining why — the checklist
  // front-loads the requirement so the user doesn't get stuck staring at
  // an empty picker. The specific requirements depend on which PFM
  // connection method is pinned (see buildAuthRedirectUrl in
  // lib/providers/post-for-me.ts, which sends the same
  // resolvePfmInstagramConnectionType() value as platform_data.instagram.
  // connection_type): "facebook" requires a linked Facebook Page;
  // "instagram" (the default, Login with Instagram) does NOT — stating
  // the Facebook Page requirement under that method would be false and
  // would wrongly tell eligible creators they can't connect. Wording
  // mirrors the existing pfmFailureCopy() IG message in
  // components/campaigns/wizard/JoinStepConnect.tsx for consistency — keep
  // the two in sync.
  // Personal Instagram logins hit Meta's "switch account" dead-end even when
  // that login IS the UGC account. We cannot bypass Meta/PFM; the
  // "Instagram says to switch account?" row documents the two workarounds.
  //
  // The "Wrong account?" row offers ACTIONS, not prose: a logout link and a
  // copyable recovery URL. The old version of this block was PROSE ONLY — it
  // described "use a private window" and "switch accounts" and then offered
  // exactly one control: Continue, straight back into the dead-end the
  // paragraph had just described. The two actions make it recoverable.
  //
  // THE COPYABLE URL IS THE IN-APP SURFACE, NOT THE OAUTH-START URL. That is
  // the whole point and it is easy to get wrong: a private window has no
  // Ripple session, and requireSession() makes /api/oauth/instagram return a
  // bare `{"error":"Unauthorized"}` 401. Handing the user the start URL would
  // replace one dead end with a rawer one. The in-app path redirects to login
  // and lands them back on the surface with a working Connect button.
  //
  // No clipboard JS: this interstitial has no CSP nonce plumbing, so an inline
  // script is exactly the class of thing that gets silently blocked. The
  // `user-select:all` <code> from lib/oauth-webview.ts selects on one click
  // and needs no JavaScript at all.
  const origin =
    process.env.NEXTAUTH_URL?.replace(/\/+$/, "") || continueUrl.origin;
  const recoveryUrl = opts.campaignId
    ? `${origin}/campaigns/${encodeURIComponent(opts.campaignId)}`
    : `${origin}${ACCOUNTS_SURFACE_PATH}`;

  const isInstagram = platform === "INSTAGRAM";
  const check = `<svg class="ck" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><circle cx="10" cy="10" r="10"/><path d="M6 10.4l2.6 2.6L14 7.6" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const checklist = isInstagram
    ? `
      <section class="card" aria-label="Instagram requirements">
        <ul class="checks">
          <li>${check}<span>Business or Creator account</span></li>
          <li>${check}<span>${
            resolvePfmInstagramConnectionType() === "facebook"
              ? "Linked to a Facebook Page"
              : "Sign in on Instagram, not Facebook"
          }</span></li>
          <li>${check}<span>Approve every permission</span></li>
        </ul>
        <p class="foot">RippleUGC never sees your password.</p>
      </section>`
    : "";

  const wrongAccountBody = isInstagram
    ? `
          <a class="secondary" href="https://www.instagram.com/accounts/logout/" target="_blank" rel="noopener noreferrer">Log out of Instagram</a>
          <p>Then press Continue. Or open this in a private window:</p>
          <code>${esc(recoveryUrl)}</code>`
    : `
          <p>${switchAdvice}</p>`;

  const switchRow = isInstagram
    ? `
      <details>
        <summary>Instagram says to switch account?</summary>
        <div class="body">
          <p>Personal accounts can't connect, and the account picker may show none. Either:</p>
          <ol>
            <li>Make the signed-in account Creator, then switch via the 3 dots.</li>
            <li>Sign in to your UGC account first, then pick Creator or Business.</li>
          </ol>
        </div>
      </details>`
    : "";

  return new NextResponse(
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Connect ${label} - RippleUGC</title>
    <style>
      :root { --ink: #111827; --muted: #6b7280; --line: #e5e7eb; --plate: #f9fafb; --bg: #fff; --chip: #e5e7eb; --edge: #d1d5db; }
      * { box-sizing: border-box; }
      body { font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; padding: 40px 16px; color: var(--ink); background: var(--bg); -webkit-font-smoothing: antialiased; }
      main { max-width: 400px; margin: 0 auto; }
      h1 { font-size: 22px; line-height: 1.2; letter-spacing: -0.01em; margin: 0 0 6px; }
      p { font-size: 14px; line-height: 1.5; color: var(--muted); margin: 0; }
      .lede { margin: 0 0 20px; }
      .card { background: var(--plate); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin: 0 0 20px; }
      .checks { list-style: none; margin: 0; padding: 0; }
      .checks li { display: flex; align-items: center; gap: 10px; font-size: 14px; line-height: 1.35; padding: 6px 0; }
      .ck { flex: none; }
      .ck circle { fill: var(--ink); }
      .ck path { stroke: var(--bg); }
      .foot { font-size: 12px; margin: 8px 0 0; padding-top: 10px; border-top: 1px solid var(--line); }
      a.primary { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 48px; padding: 0 16px; border-radius: 10px; background: var(--ink); color: var(--bg); text-decoration: none; font-size: 15px; font-weight: 600; }
      a.primary:focus-visible, a.secondary:focus-visible, summary:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
      .hint { font-size: 13px; text-align: center; margin: 10px 0 28px; }
      .more { border-top: 1px solid var(--line); }
      details { border-bottom: 1px solid var(--line); }
      summary { display: flex; align-items: center; justify-content: space-between; min-height: 48px; cursor: pointer; list-style: none; font-size: 14px; font-weight: 500; color: var(--ink); }
      summary::-webkit-details-marker { display: none; }
      summary::after { content: ""; width: 7px; height: 7px; border-right: 1.5px solid var(--muted); border-bottom: 1.5px solid var(--muted); transform: rotate(45deg); margin: -4px 4px 0 12px; }
      details[open] summary::after { transform: rotate(-135deg); margin-top: 4px; }
      .body { padding: 0 0 16px; display: grid; gap: 10px; }
      .body p, .body ol { font-size: 13px; line-height: 1.5; color: var(--muted); margin: 0; }
      .body ol { padding-left: 18px; display: grid; gap: 4px; }
      a.secondary { display: inline-flex; align-items: center; justify-content: center; justify-self: start; min-height: 44px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--edge); color: var(--ink); text-decoration: none; font-size: 13px; font-weight: 600; }
      code { display: block; word-break: break-all; user-select: all; -webkit-user-select: all; font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--chip); color: var(--ink); padding: 10px 12px; border-radius: 8px; }
      @media (prefers-color-scheme: dark) {
        :root { --ink: #f4f4f5; --muted: #a1a1aa; --line: #27272a; --plate: #18181b; --bg: #0b0b0c; --chip: #27272a; --edge: #3f3f46; }
      }
    </style>
  </head>
  <body>
    <main>
      <h1>Connect ${label}</h1>
      <p class="lede">Uses the ${label} account signed in to this browser.</p>${checklist}
      <a class="primary" href="${href}">Continue to ${label}</a>
      <p class="hint">${hint}</p>
      <div class="more">
      <details>
        <summary>Wrong account?</summary>
        <div class="body">${wrongAccountBody}
        </div>
      </details>${switchRow}
      <details>
        <summary>Already connected?</summary>
        <div class="body">
          <p>It's under Accounts. Reconnecting skips the login screen. Adding another? Use a private window.</p>
        </div>
      </details>
      </div>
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

/** Relative in-app paths only — blocks open-redirect via @evil.com style values. */
export function safePfmReturnUrl(raw: string | null | undefined): string {
  if (!raw) return ACCOUNTS_SURFACE_PATH;
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("://") ||
    trimmed.includes("@") ||
    trimmed.includes("\\")
  ) {
    return ACCOUNTS_SURFACE_PATH;
  }
  return trimmed;
}

function parsePfmAccountIds(searchParams: URLSearchParams): string[] {
  const rawValues = [
    ...searchParams.getAll("accountIds"),
    ...searchParams.getAll("accountIds[]"),
    ...searchParams.getAll("account_ids"),
    ...(searchParams.get("accountId") ? [searchParams.get("accountId")!] : []),
  ];
  const ids = new Set<string>();

  for (const raw of rawValues) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === "string" && item.trim()) {
              ids.add(item.trim());
            }
          }
          continue;
        }
      } catch {
        // Fall through to comma splitting below.
      }
    }

    for (const id of trimmed.split(",")) {
      const clean = id.trim();
      if (clean) ids.add(clean);
    }
  }

  return Array.from(ids);
}

export interface PfmCallbackParams {
  platformParam: Platform | undefined;
  campaignIdRaw: string | null;
  returnUrlBase: string;
  providerAccountIds: string[];
  isExplicitFailure: boolean;
  providerError: string | null;
}

/**
 * Bounded, allow-listed detail slug for a Post-For-Me EXPLICIT-FAILURE
 * callback (isSuccess=false) — NEVER the raw upstream `error` text, which is
 * PFM-controlled prose that must never be echoed verbatim into a redirect URL
 * or a postMessage payload. Threaded onto the failure redirect (`&detail=`)
 * and the `popupCloseOrRedirect` payload so components/accounts/AccountsContent.tsx and
 * JoinStepConnect.tsx can render specific, platform-aware copy instead of the
 * bare "post_for_me_failed" slug.
 *
 * Root-caused (2026-07-20, prod logs): every observed instance of the
 * "post_for_me_failed" toast was PFM's hosted OAuth returning isSuccess=false
 * with error="No valid accounts found" (Facebook: no Page access granted) or
 * error="No code provided" (user cancelled) — never an app exception.
 */
export type PfmFailureDetail = "no_valid_accounts" | "cancelled" | "generic";

export function mapPfmFailureDetail(
  providerError: string | null | undefined,
): PfmFailureDetail {
  const normalized = providerError?.trim().toLowerCase() ?? "";
  if (normalized === "no valid accounts found") return "no_valid_accounts";
  if (normalized === "no code provided") return "cancelled";
  return "generic";
}

/** Parse PFM callback query params + cookie fallbacks for the post-for-me callback. */
export function parsePfmCallbackParams(
  req: NextRequest,
  validPlatforms: readonly Platform[],
): PfmCallbackParams {
  const { searchParams } = new URL(req.url);
  const cookie = readPfmReturnCookie(req);
  const platformParam = (searchParams.get("platform")?.toUpperCase() as
    | Platform
    | undefined) ?? cookie?.platform;
  const isSuccess = searchParams.get("isSuccess");
  const isExplicitFailure =
    typeof isSuccess === "string" && isSuccess.toLowerCase() === "false";

  return {
    platformParam:
      platformParam && validPlatforms.includes(platformParam)
        ? platformParam
        : undefined,
    campaignIdRaw:
      searchParams.get("campaignId") || cookie?.campaignId || null,
    // The cookie's allow-listed returnUrl (set at OAuth-start for an account-
    // level wizard connect) wins over the query param — PFM Quickstart strips
    // per-request query, so the cookie is the only channel that survives. Falls
    // back to the legacy query-param path (default /accounts) when absent.
    returnUrlBase:
      cookie?.returnUrl ?? safePfmReturnUrl(searchParams.get("returnUrl")),
    providerAccountIds: parsePfmAccountIds(searchParams),
    isExplicitFailure,
    providerError: searchParams.get("error"),
  };
}
