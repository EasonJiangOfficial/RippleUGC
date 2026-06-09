/**
 * GET /api/oauth/slack — start the Slack OAuth v2 flow (brand-only).
 *
 * Redirects the brand to Slack's authorize screen requesting the bot scopes the
 * approval flow needs. After they install, Slack redirects to
 * /api/oauth/slack/callback with `code` + our signed `state`.
 *
 * Scopes:
 *   chat:write          — post + update approval messages
 *   channels:read       — list public channels for the per-creator mapping UI
 *   groups:read         — list private channels the bot is in
 *
 * Brand-scoped via requireBrandSession (creator ⇒ 403). State is HMAC-signed
 * with the brandId (CSRF + brand binding). Missing creds ⇒ clear 500.
 */
import { NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { createBrandOAuthState } from "@/lib/messaging/oauth-state";

export const runtime = "nodejs";

const SLACK_BOT_SCOPES = "chat:write,channels:read,groups:read";

export async function GET(): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const clientId = process.env.SLACK_CLIENT_ID;
  const baseUrl = process.env.NEXTAUTH_URL;
  if (!clientId || !baseUrl) {
    return NextResponse.json(
      { error: "Slack OAuth is not configured (SLACK_CLIENT_ID / NEXTAUTH_URL)" },
      { status: 500 },
    );
  }

  const state = createBrandOAuthState(brandId);
  const redirectUri = `${baseUrl}/api/oauth/slack/callback`;

  const url = new URL("https://slack.com/oauth/v2/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("scope", SLACK_BOT_SCOPES);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);

  return NextResponse.redirect(url.toString());
}
