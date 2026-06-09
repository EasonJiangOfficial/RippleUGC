/**
 * GET /api/oauth/slack/callback — finish the Slack OAuth v2 flow.
 *
 * Slack redirects here with `code` + our signed `state`. We:
 *   1. requireBrandSession (brand-only) + verify the state's brandId MATCHES the
 *      session brand (CSRF + IDOR).
 *   2. Exchange the code for a bot token via oauth.v2.access.
 *   3. Store the brand's connection — encrypting the bot token onto the brand's
 *      master CampaignMessaging (scoped to the authenticated brand).
 *
 * Required env: SLACK_CLIENT_ID, SLACK_CLIENT_SECRET, NEXTAUTH_URL. Missing
 * creds ⇒ a clear redirect with an error, never a crash.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { verifyBrandOAuthState } from "@/lib/messaging/oauth-state";
import { exchangeSlackOAuthCode } from "@/lib/messaging/slack";
import { saveSlackConnection } from "@/lib/messaging/connect";

export const runtime = "nodejs";

function settingsRedirect(baseUrl: string, status: string): NextResponse {
  return NextResponse.redirect(`${baseUrl}/brand/settings?slack=${status}`);
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const baseUrl = process.env.NEXTAUTH_URL ?? "http://localhost:3000";
  const { searchParams } = new URL(req.url);

  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const errorParam = searchParams.get("error");
  if (errorParam) return settingsRedirect(baseUrl, "denied");

  const code = searchParams.get("code");
  const state = searchParams.get("state");

  const stateBrandId = verifyBrandOAuthState(state);
  if (!stateBrandId || stateBrandId !== brandId) {
    return settingsRedirect(baseUrl, "invalid_state");
  }
  if (!code) return settingsRedirect(baseUrl, "no_code");

  const clientId = process.env.SLACK_CLIENT_ID;
  const clientSecret = process.env.SLACK_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    console.error("[oauth/slack/callback] SLACK_CLIENT_ID/SECRET not configured");
    return settingsRedirect(baseUrl, "not_configured");
  }

  let result;
  try {
    result = await exchangeSlackOAuthCode({
      code,
      clientId,
      clientSecret,
      redirectUri: `${baseUrl}/api/oauth/slack/callback`,
    });
  } catch (err) {
    console.error("[oauth/slack/callback] token exchange failed:", err);
    return settingsRedirect(baseUrl, "exchange_failed");
  }

  try {
    await saveSlackConnection({
      brandId,
      teamId: result.teamId,
      teamName: result.teamName,
      botToken: result.botToken,
    });
  } catch (err) {
    console.error("[oauth/slack/callback] failed to persist connection:", err);
    return settingsRedirect(baseUrl, "save_failed");
  }

  return settingsRedirect(baseUrl, "connected");
}
