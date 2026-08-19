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
 * Default stays "popup", so an unstamped legacy hit renders today's copy
 * byte-for-byte.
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

  // "Not the account you want?" — the switch instruction, per transport.
  const switchAdvice = isPopup
    ? `close this popup, switch accounts or use a private window, then start Connect again`
    : `switch accounts in this tab or use a private window first, then start Connect again`;

  // Where the user ends up after authorizing, per transport.
  const returnNote = isPopup
    ? `This opens in a new window or tab to log in. Once you're done there, come back to this page (or RippleUGC) to continue.`
    : `This continues in this tab. Once ${esc(label)} is done you'll land back on RippleUGC automatically — you don't need to close anything.`;

  // INSTAGRAM-only: Meta's account picker silently shows nothing for
  // ineligible accounts, with no error explaining why — this callout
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
  // components/campaigns/wizard/JoinStepConnect.tsx for consistency.
  // Personal Instagram logins hit Meta's "switch account" dead-end even when
  // that login IS the UGC account. We cannot bypass Meta/PFM; document the
  // two workarounds next to the Business/Creator requirement.
  //
  // Until now this block was PROSE ONLY — it described "use a private window"
  // and "switch accounts" and then offered exactly one control: Continue,
  // straight back into the dead-end the paragraph had just described. The two
  // actions below make it recoverable.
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

  const instagramPersonalSwitchNote = `
        <p><strong>If Instagram tells you to switch:</strong> a Personal account already logged in in this browser cannot continue, even if it is the UGC account you want. Either convert that logged-in account to <strong>Creator</strong>, then use the <strong>3 dots</strong> menu to switch accounts and continue; or log into your UGC Instagram account in this browser first, then switch it to Creator or Business when Instagram prompts you.</p>
        <a class="secondary" href="https://www.instagram.com/accounts/logout/" target="_blank" rel="noopener noreferrer">Log out of Instagram</a>
        <p class="hint">Opens in a new tab — log out, come back here, press Continue.</p>
        <p class="hint">Or paste this into a private window and connect there:</p>
        <code>${esc(recoveryUrl)}</code>`;

  const instagramRequirements =
    platform === "INSTAGRAM"
      ? resolvePfmInstagramConnectionType() === "facebook"
        ? `
      <div class="callout">
        <h2>Before you continue</h2>
        <p>Meta's account picker only lists Instagram accounts that meet all of these — if yours doesn't, the picker will look empty with no explanation:</p>
        <ul>
          <li>Instagram <strong>Business</strong> or <strong>Creator</strong> account</li>
          <li>Linked to a Facebook Page</li>
          <li>Approve <strong>every</strong> permission on Meta's login screens</li>
        </ul>
        ${instagramPersonalSwitchNote}
      </div>`
        : `
      <div class="callout">
        <h2>Before you continue</h2>
        <p>Meta's login only proceeds for Instagram accounts that meet all of these — if yours doesn't, it will fail with no explanation:</p>
        <ul>
          <li>Instagram <strong>Business</strong> or <strong>Creator</strong> account</li>
          <li>You sign in on <strong>Instagram's own site</strong> with your Instagram account, not through Facebook. RippleUGC never sees or stores your password.</li>
          <li>Approve <strong>every</strong> permission on Meta's login screens</li>
        </ul>
        ${instagramPersonalSwitchNote}
      </div>`
      : "";

  return new NextResponse(
    `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Confirm ${label} Account</title>
    <style>
      body { font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; padding: 32px; color: #111827; background: #fff; }
      main { max-width: 420px; margin: 0 auto; }
      h1 { font-size: 20px; line-height: 1.25; margin: 0 0 12px; }
      p { font-size: 14px; line-height: 1.5; color: #4b5563; margin: 0 0 16px; }
      a.primary { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 16px; border-radius: 8px; background: #111827; color: #fff; text-decoration: none; font-size: 14px; font-weight: 600; }
      a.secondary { display: inline-flex; align-items: center; justify-content: center; min-height: 40px; padding: 0 14px; border-radius: 8px; background: transparent; border: 1px solid #d1d5db; color: #111827; text-decoration: none; font-size: 13px; font-weight: 600; margin: 0 0 8px; }
      code { display: block; word-break: break-all; user-select: all; -webkit-user-select: all; font-size: 12px; background: #e5e7eb; color: #111827; padding: 10px; border-radius: 8px; margin: 0; }
      .callout { background: #f3f4f6; border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px 16px; margin: 0 0 16px; }
      .callout h2 { font-size: 14px; line-height: 1.25; margin: 0 0 6px; color: #111827; }
      .callout p { font-size: 13px; margin: 0 0 8px; }
      .callout ul { margin: 0; padding-left: 18px; font-size: 13px; line-height: 1.5; color: #4b5563; }
      .callout li { margin: 0 0 2px; }
      .hint { font-size: 13px; line-height: 1.45; color: #6b7280; margin: 0 0 6px; }
      .note { font-size: 13px; color: #6b7280; }
      @media (prefers-color-scheme: dark) {
        body { background: #0b0b0c; color: #f4f4f5; }
        p { color: #a1a1aa; }
        a.primary { background: #f4f4f5; color: #0b0b0c; }
        a.secondary { border-color: #3f3f46; color: #f4f4f5; }
        code { background: #27272a; color: #f4f4f5; }
        .callout { background: #18181b; border-color: #27272a; }
        .callout h2 { color: #f4f4f5; }
        .callout ul { color: #a1a1aa; }
        .hint, .note { color: #a1a1aa; }
      }
    </style>
  </head>
  <body>
    <main>
      <h1>Confirm the ${label} account first</h1>
      <p>Post for Me may use the ${label} account already signed in to this browser. If that is not the account you want to connect, ${switchAdvice}.</p>
      <p>Already connected this ${label} account? It lives under <strong>Accounts</strong> — reconnecting shows no new login screen. To add a <em>different</em> ${label} account, sign in as that account or use a private window first.</p>${instagramRequirements}
      <p class="note">${returnNote}</p>
      <a class="primary" href="${href}">Continue to ${label}</a>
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
