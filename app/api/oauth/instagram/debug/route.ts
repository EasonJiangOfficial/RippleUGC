/**
 * GET /api/oauth/instagram/debug — ADMIN ONLY.
 *
 * Returns the exact OAuth init URL + redirect_uri that the live deployment will
 * generate. Use it to debug "Invalid redirect_uri" by comparing the returned
 * redirect_uri to what is registered in the Meta App Dashboard.
 *
 * ⛔ IT USED TO SAY "without requiring a session", AND THAT WAS THE BUG
 * (2026-09-06). The old docblock's "No secrets are returned" was true of the
 * app SECRET and false of the deployment configuration. Measured on the QA
 * lane with no cookies at all:
 *
 *   $ curl -sS -w '%{http_code} %{content_type}' \
 *       http://localhost:3104/api/oauth/instagram/debug
 *   200 application/json
 *   {"env":{…,"NEXTAUTH_URL":"http://localhost:3104",…},
 *    "generated":{"redirect_uri_sent_to_meta":"…","full_oauth_url":"…"}}
 *
 * — i.e. `NEXTAUTH_URL` verbatim, whether `INSTAGRAM_APP_ID` is set, whether
 * its format is valid, its first four characters, the exact redirect_uri, and
 * the fully constructed Meta authorize URL, to any stranger.
 *
 * ⚠️ AND IT WAS THE ONE ROUTE IN ITS FAMILY THAT ANSWERED ONE. All eight real
 * `/api/oauth/*` callbacks answer `404 text/plain` with a 9-byte body to a
 * code-less request — the deliberate bail at `middleware.ts:98-152` added after
 * Safe Browsing flagged this deployment for HTML served from a callback URL
 * (docs/SECURITY.md). This route is not a `/callback`, so that bail never
 * covered it, and `/api/oauth` is 404'd only for the bare path. It sat in
 * exactly the URL family a crawler samples, answering 200 with a JSON body.
 *
 * ⛳ GATED RATHER THAN DELETED, on purpose. Instagram's connect flow has been a
 * recurring source of real incidents here, and this route is genuinely how the
 * redirect_uri mismatch gets diagnosed. `requireAdmin()` with no grant admits
 * any admin — the narrowest thing that keeps the tool while closing the
 * disclosure. Pinned by
 * `__tests__/qa/tenancy-and-security/ts-04-instagram-debug-is-public.test.ts`.
 *
 * Pretty-print (signed in as an admin):
 *   https://www.rippleugc.com/api/oauth/instagram/debug
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";

const IG_AUTH_URL = "https://www.instagram.com/oauth/authorize";
const SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
  "instagram_business_manage_insights",
].join(",");

export async function GET(): Promise<NextResponse> {
  // ⛔ BEFORE ANY ENV IS READ, let alone rendered. A stranger must not be able
  // to tell the difference between this route and its 404ing siblings.
  const { error } = await requireAdmin();
  if (error) return error;

  const appId = process.env.INSTAGRAM_APP_ID?.trim() ?? null;
  const nextAuthUrl = process.env.NEXTAUTH_URL?.trim() ?? null;

  const baseUrl = nextAuthUrl?.replace(/\/+$/, "") ?? null;
  const redirectUri = baseUrl
    ? `${baseUrl}/api/oauth/instagram/callback`
    : null;

  const exampleAuthUrl =
    appId && redirectUri
      ? `${IG_AUTH_URL}?${new URLSearchParams({
          client_id: appId,
          redirect_uri: redirectUri,
          response_type: "code",
          scope: SCOPES,
          state: "DEBUG_NONCE",
        }).toString()}`
      : null;

  return NextResponse.json(
    {
      env: {
        INSTAGRAM_APP_ID_present: Boolean(appId),
        INSTAGRAM_APP_ID_format_valid:
          appId !== null && /^\d{10,20}$/.test(appId),
        INSTAGRAM_APP_ID_first_4_chars: appId?.slice(0, 4) ?? null,
        NEXTAUTH_URL: nextAuthUrl,
        NEXTAUTH_URL_has_trailing_slash:
          nextAuthUrl !== null && nextAuthUrl !== nextAuthUrl.replace(/\/+$/, ""),
      },
      generated: {
        redirect_uri_sent_to_meta: redirectUri,
        full_oauth_url: exampleAuthUrl,
      },
      checklist: [
        "Does redirect_uri_sent_to_meta EXACTLY match the URI registered in Meta App Dashboard? (case-sensitive, trailing-slash sensitive)",
        "Did you register it under 'Instagram > API setup with Instagram login > Business login > OAuth redirect URIs' — NOT under 'API setup with Facebook login'?",
        "Does INSTAGRAM_APP_ID_first_4_chars match the App ID at the top of your Meta App Dashboard?",
        "If NEXTAUTH_URL_has_trailing_slash is true — fix the env var (we strip it in code, but worth fixing).",
      ],
    },
    { status: 200 },
  );
}
