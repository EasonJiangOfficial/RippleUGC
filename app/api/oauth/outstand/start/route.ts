/**
 * GET /api/oauth/outstand/start?network=<instagram|tiktok|youtube|facebook>
 *
 * Two steps, not one.
 *
 *  1. Bare hit → render the ACCOUNT NOTICE (below). No state is minted, no
 *     Outstand call is made, nothing is changed.
 *  2. `&go=1` → mint the single-use signed state (httpOnly cookie) and redirect
 *     to Outstand's hosted connect page, exactly as before.
 *
 * WHY THE NOTICE EXISTS (owner report, 2026-08-20)
 * ────────────────────────────────────────────────
 * "when I removed my tiktok account and hit connect it just reconnected the
 * same one I had before when it shouldve brought up the oauth screen with the
 * account selector".
 *
 * The account was NOT re-linked by anything on our side. Deleting a
 * `ConnectedAccount` hard-deletes the row (app/api/accounts/[id]/route.ts), and
 * the callback's upsert only lands on an existing row when the platform hands
 * back the SAME `network_unique_id`. It did, because TikTok auto-authorized the
 * session already live in that browser and never showed a chooser. The reuse is
 * the BROWSER'S platform session, one hop past anything we control.
 *
 * WHY WE CANNOT JUST FORCE A RE-PROMPT
 * ────────────────────────────────────
 * We never build the platform's authorize URL. Outstand does, with Outstand's
 * client key. Our only two levers both dead-end:
 *
 *   - `POST /v1/social-networks/{n}/auth-url` accepts NO options. Probed live
 *     2026-08-20 with `force_login`, `prompt: "login"`, `force_authentication`
 *     and `force_reauth`: all four returned 400.
 *   - The hosted connect URL is a bare server-side 307 whose ONLY documented
 *     parameter is `redirect_uri` (verified live: the endpoint 307s straight
 *     back to our callback). TikTok's own `disable_auto_auth=1` is a parameter
 *     on a URL we do not construct and cannot reach.
 *
 * So the platform genuinely cannot be forced to re-prompt from here. The notice
 * is the honest alternative: say what is about to happen, name the accounts
 * already connected, and give the one action that actually works (sign out of
 * that platform in this browser, or use a private window). An honest
 * instruction beats a silent wrong result.
 *
 * NOT the cause, ruled out with production data rather than assumed:
 *   - Outstand short-circuiting its own stored connection. Our single Outstand
 *     org already holds 2 distinct TikTok, 2 distinct Instagram and 5 distinct
 *     YouTube accounts, all connected through this same per-org hosted URL. A
 *     short-circuit could not have produced the second one.
 *   - The callback upsert. Its key is `(userId, platform, platformUserId)`, so
 *     a genuinely different account inserts a NEW row; it can only reuse a row
 *     when the platform returns the same account, which is the symptom, not the
 *     cause. `retireSupersededAccounts` never merges two rows sharing a
 *     provider, so the 119 production user+platform pairs holding more than one
 *     account are untouched by any of this.
 *
 * A local delete does NOT disconnect the account on Outstand's side, and this
 * change deliberately leaves that alone: it is a live outbound write against
 * real accounts. See the report accompanying this change.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  OUTSTAND_STATE_COOKIE,
  OUTSTAND_STATE_TTL_SECONDS,
  createOutstandState,
  getOutstandConnectUrl,
  networkToPlatform,
  toOutstandNetwork,
  type OutstandNetwork,
} from "@/lib/oauth-outstand";
import {
  OAUTH_TRANSPORT_PARAM,
  normalizeTransport,
  setOAuthTransportCookie,
} from "@/lib/oauth-transport";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import {
  accountNeedsProviderReconnect,
  isProviderCutoverActive,
} from "@/lib/accounts/provider-cutover";

/** Present ⇒ the creator has read the notice and pressed Continue. */
export const OUTSTAND_CONTINUE_PARAM = "go";

/** Display names for the notice copy. */
const NETWORK_LABEL: Record<OutstandNetwork, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  facebook: "Facebook",
};

/** HTML-escape — safe in text nodes and inside `href="..."`. */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * The notice. Static HTML, no script at all — so it cannot be broken by a CSP
 * nonce miss, an in-app webview that defers inline scripts, or JS being off.
 * `style-src` keeps `'unsafe-inline'` (middleware.ts), so the inline stylesheet
 * needs no nonce. Sized for 390px first.
 */
function renderNotice(
  network: OutstandNetwork,
  continueHref: string,
  /** Handles already connected on the CURRENT provider — a reconnect refreshes these. */
  current: readonly string[],
  /** Handles still on the OLD provider — a reconnect REPLACES these. */
  stale: readonly string[],
): NextResponse {
  const name = NETWORK_LABEL[network];
  // "an Instagram account", "a TikTok account". Correct for all four labels.
  const article = /^[AEIOU]/.test(name) ? "an" : "a";
  const handles = (list: readonly string[]) =>
    list.map((h) => `<strong>@${esc(h)}</strong>`).join(", ");
  // Two DIFFERENT truths, so two different sentences. The query behind this
  // used to ignore `provider`, so a Post-for-Me row was described as merely
  // "refreshed" — while ReconnectAccountsBanner, one screen earlier, had just
  // told the same creator that connection cannot post any more. A stale row is
  // not refreshed by a reconnect: a new row is written on the current provider
  // and the old one is retired (lib/accounts/retire-superseded.ts).
  const already =
    [
      current.length > 0
        ? `Already connected: ${handles(current)}. Connecting the same one again only refreshes it.`
        : "",
      stale.length > 0
        ? `Connected through our old publishing partner: ${handles(stale)}. That connection cannot post any more. Connecting it again replaces it with one that works.`
        : "",
    ]
      .filter(Boolean)
      .map((line) => `<p class="note">${line}</p>`)
      .join("\n");

  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>RippleUGC</title><meta name="robots" content="noindex, nofollow">
<style>
:root { color-scheme: light; }
body { margin: 0; background: #f6f6f7; color: #18181b; min-height: 100vh;
  display: flex; align-items: center; justify-content: center;
  font: 16px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
main { width: 100%; max-width: 26rem; margin: 0 auto; padding: 2rem 1.25rem; }
h1 { font-size: 1.375rem; line-height: 1.25; margin: 0 0 1rem; }
p { margin: 0 0 1rem; }
.note { background: #fff; border: 1px solid #e4e4e7; border-radius: 12px; padding: 0.875rem 1rem; }
ul { margin: 0 0 1.5rem; padding-left: 1.25rem; }
li { margin-bottom: 0.5rem; }
a.cta { display: block; text-align: center; background: #18181b; color: #fff;
  text-decoration: none; font-weight: 600; border-radius: 12px; padding: 0.875rem 1rem; }
a.cta:hover { background: #3f3f46; }
</style></head><body><main>
<h1>Connect ${article} ${esc(name)} account</h1>
${already}
<p>${esc(name)} connects whichever account is already signed in to this browser. It does not always ask you to choose.</p>
<p>To connect a different account, do one of these first:</p>
<ul>
<li>Sign out of ${esc(name)} in this browser, then come back and continue.</li>
<li>Or open RippleUGC in a private browsing window and start the connect there.</li>
</ul>
<a class="cta" href="${esc(continueHref)}">Continue to ${esc(name)}</a>
</main></body></html>`;

  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);

  // Off-list network → refused before anything is minted or any call is made.
  const network = toOutstandNetwork(searchParams.get("network"));
  if (!network) {
    return NextResponse.json(
      { error: "Unsupported network" },
      { status: 400 },
    );
  }

  // Ownership-validated here so the state can never carry a foreign campaign.
  const campaignIdRaw = searchParams.get("campaignId");
  let campaignId: string | null = null;
  if (campaignIdRaw) {
    const camp = await prisma.campaign.findFirst({
      where: { id: campaignIdRaw, userId: userId! },
      select: { id: true },
    });
    campaignId = camp?.id ?? null;
  }

  const transport = normalizeTransport(
    searchParams.get(OAUTH_TRANSPORT_PARAM),
  );

  // ── Step 1: the notice ──
  // Nothing is minted and Outstand is not called, so the 15 minute state TTL
  // starts when the creator presses Continue rather than while they read.
  if (searchParams.get(OUTSTAND_CONTINUE_PARAM) !== "1") {
    const params = new URLSearchParams({ network });
    if (campaignId) params.set("campaignId", campaignId);
    params.set(OAUTH_TRANSPORT_PARAM, transport);
    params.set(OUTSTAND_CONTINUE_PARAM, "1");

    const live = await prisma.connectedAccount.findMany({
      where: {
        userId: userId!,
        platform: networkToPlatform(network),
        disconnectedAt: null,
      },
      // `provider` is what decides which of the two sentences is true for a
      // given handle. Selecting only `username` is why the notice could claim
      // a dead Post-for-Me connection would merely be "refreshed".
      select: { username: true, provider: true },
      orderBy: { username: "asc" },
      take: 5,
    });

    const cutoverActive = isProviderCutoverActive();
    const named = live.filter((a) => Boolean(a.username));
    return renderNotice(
      network,
      `/api/oauth/outstand/start?${params.toString()}`,
      named
        .filter((a) => !accountNeedsProviderReconnect(a.provider, cutoverActive))
        .map((a) => a.username),
      named
        .filter((a) => accountNeedsProviderReconnect(a.provider, cutoverActive))
        .map((a) => a.username),
    );
  }

  // ── Step 2: hand off ──
  const origin = process.env.NEXTAUTH_URL?.replace(/\/+$/, "") ?? new URL(req.url).origin;

  let authorizeUrl: string;
  try {
    authorizeUrl = await getOutstandConnectUrl(
      network,
      `${origin}/api/oauth/outstand/callback`,
    );
  } catch (err) {
    console.error(
      "[outstand/start] could not resolve the connect URL:",
      err instanceof Error ? err.message : err,
    );
    const sep = ACCOUNTS_SURFACE_PATH.includes("?") ? "&" : "?";
    return NextResponse.redirect(
      `${origin}${ACCOUNTS_SURFACE_PATH}${sep}error=outstand_unavailable`,
    );
  }

  const res = NextResponse.redirect(authorizeUrl);
  res.cookies.set(
    OUTSTAND_STATE_COOKIE,
    createOutstandState({ userId: userId!, network, campaignId }),
    {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: OUTSTAND_STATE_TTL_SECONDS,
    },
  );
  setOAuthTransportCookie(res, transport);
  return res;
}
