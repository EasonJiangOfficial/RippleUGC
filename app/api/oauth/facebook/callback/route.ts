/**
 * GET /api/oauth/facebook/callback
 *
 * Facebook Login for Business — Graph API path. Replaces the legacy
 * Instagram Login API callback.
 *
 * Flow:
 *   1. Verify session + nonce (CSRF).
 *   2. Exchange `code` for short-lived user token.
 *   3. Exchange short-lived → long-lived (60 day) user token.
 *   4. List the user's Pages with `instagram_business_account`.
 *   5. Filter to Pages that actually have a linked IG Business Account.
 *      - 0 valid pages → redirect with `no_ig_business_linked` error.
 *      - 1 valid page → auto-finalize via `connectFacebookPage`.
 *      - 2+ valid pages → stash state in Redis, redirect to `/accounts?fb_picker=1`.
 *
 * See docs/META_API_REFERENCE_2026.md sections 2 and 3.
 */
import { NextRequest, NextResponse } from "next/server";
import axios, { isAxiosError } from "axios";
import { requireSession } from "@/lib/session";
import {
  verifyOAuthNonce,
  storeFbOauthPending,
  type FbOauthPendingPage,
} from "@/lib/oauth-state";
import { popupCloseOrRedirect } from "@/lib/oauth-callback";
import { connectFacebookPage } from "@/lib/instagram/connect-fb-page";

const GRAPH = "https://graph.facebook.com/v25.0";
const FB_TOKEN_URL = `${GRAPH}/oauth/access_token`;
const FB_ME_ACCOUNTS_URL = `${GRAPH}/me/accounts`;
const REQUEST_TIMEOUT_MS = 15_000;

interface ShortTokenResponse {
  access_token?: unknown;
  token_type?: unknown;
}

interface LongTokenResponse {
  access_token?: unknown;
  token_type?: unknown;
  expires_in?: unknown;
}

interface MeAccountsResponse {
  data?: Array<{
    id?: unknown;
    name?: unknown;
    access_token?: unknown;
    instagram_business_account?: { id?: unknown } | null;
  }>;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function redirectFail(reason: string): NextResponse {
  return popupCloseOrRedirect(
    `${process.env.NEXTAUTH_URL}/accounts?error=${encodeURIComponent(reason)}`,
    "instagram",
    false,
  );
}

function redirectSuccess(campaignId: string | null): NextResponse {
  const target = campaignId
    ? `/campaigns/${campaignId}?success=instagram`
    : `/accounts?success=instagram`;
  return popupCloseOrRedirect(
    `${process.env.NEXTAUTH_URL}${target}`,
    "instagram",
    true,
  );
}

function redirectPicker(campaignId: string | null): NextResponse {
  const params = new URLSearchParams({ fb_picker: "1" });
  if (campaignId) params.set("campaignId", campaignId);
  return popupCloseOrRedirect(
    `${process.env.NEXTAUTH_URL}/accounts?${params.toString()}`,
    "instagram",
    true,
  );
}

function logSafeError(
  step: string,
  err: unknown,
): void {
  if (isAxiosError(err)) {
    const detail =
      (err.response?.data as { error?: { message?: string } } | undefined)
        ?.error?.message ?? err.message;
    const status = err.response?.status ?? "unknown";
    const safeParams = { ...(err.config?.params ?? {}) } as Record<
      string,
      unknown
    >;
    delete safeParams.client_secret;
    delete safeParams.access_token;
    delete safeParams.fb_exchange_token;
    delete safeParams.code;
    console.error(
      `[facebook/callback] step=${step} HTTP ${status} detail=${detail}`,
    );
    console.error(
      `[facebook/callback] request URL: ${err.config?.url ?? ""}`,
    );
    console.error(
      `[facebook/callback] request params (sanitized):`,
      JSON.stringify(safeParams),
    );
    return;
  }
  console.error(
    `[facebook/callback] step=${step}`,
    err instanceof Error ? err.message : String(err),
  );
}

async function exchangeCodeForShortToken(code: string): Promise<string> {
  const form = new URLSearchParams({
    client_id: process.env.INSTAGRAM_APP_ID!,
    client_secret: process.env.INSTAGRAM_APP_SECRET!,
    redirect_uri: `${process.env.NEXTAUTH_URL}/api/oauth/facebook/callback`,
    code,
  });
  const res = await axios.post<ShortTokenResponse>(
    FB_TOKEN_URL,
    form.toString(),
    {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      timeout: REQUEST_TIMEOUT_MS,
    },
  );
  const token = asString(res.data.access_token);
  if (!token) throw new Error("Empty short-lived access token in response");
  return token;
}

async function exchangeShortForLongToken(
  shortToken: string,
): Promise<{ token: string; expiresIn: number }> {
  const res = await axios.get<LongTokenResponse>(FB_TOKEN_URL, {
    params: {
      grant_type: "fb_exchange_token",
      client_id: process.env.INSTAGRAM_APP_ID!,
      client_secret: process.env.INSTAGRAM_APP_SECRET!,
      fb_exchange_token: shortToken,
    },
    timeout: REQUEST_TIMEOUT_MS,
  });
  const token = asString(res.data.access_token);
  if (!token) throw new Error("Empty long-lived access token in response");
  // Long-lived FB User tokens are 60 days = 5184000s; default to that if missing
  const expiresIn = asNumber(res.data.expires_in) ?? 60 * 24 * 60 * 60;
  return { token, expiresIn };
}

async function fetchPagesWithIg(
  longToken: string,
): Promise<FbOauthPendingPage[]> {
  const res = await axios.get<MeAccountsResponse>(FB_ME_ACCOUNTS_URL, {
    params: {
      fields: "id,name,access_token,instagram_business_account",
      access_token: longToken,
    },
    timeout: REQUEST_TIMEOUT_MS,
  });

  const data = Array.isArray(res.data.data) ? res.data.data : [];
  const valid: FbOauthPendingPage[] = [];

  for (const page of data) {
    const pageId = asString(page.id);
    const pageName = asString(page.name) ?? "Untitled Page";
    const pageAccessToken = asString(page.access_token);
    const igId = asString(page.instagram_business_account?.id);
    if (!pageId || !pageAccessToken || !igId) continue;
    valid.push({
      pageId,
      pageName,
      pageAccessToken,
      igBusinessAccountId: igId,
    });
  }

  return valid;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const errorParam = searchParams.get("error");

  // CSRF: verify nonce before doing anything
  const nonceValid = await verifyOAuthNonce(userId!, state);
  if (!nonceValid) {
    return redirectFail("invalid_state");
  }

  // Extract optional campaignId from "nonce:campaignId" state form
  const campaignId = state?.includes(":")
    ? state.split(":").slice(1).join(":") || null
    : null;

  if (errorParam || !code) {
    console.error(
      "[facebook/callback] denied or no code; errorParam:",
      errorParam,
    );
    return redirectFail("instagram_denied");
  }

  try {
    const shortToken = await exchangeCodeForShortToken(code);
    const { token: longToken, expiresIn: longTokenExpiresIn } =
      await exchangeShortForLongToken(shortToken);
    const pages = await fetchPagesWithIg(longToken);

    if (pages.length === 0) {
      return redirectFail("no_ig_business_linked");
    }

    if (pages.length === 1) {
      const page = pages[0];
      await connectFacebookPage({
        userId: userId!,
        igBusinessAccountId: page.igBusinessAccountId,
        pageId: page.pageId,
        pageName: page.pageName,
        pageAccessToken: page.pageAccessToken,
        userAccessToken: longToken,
        userTokenExpiresIn: longTokenExpiresIn,
        campaignId,
      });
      return redirectSuccess(campaignId);
    }

    // 2+ pages: stash and let the user pick
    await storeFbOauthPending(userId!, {
      userToken: longToken,
      userTokenExpiresIn: longTokenExpiresIn,
      campaignId,
      pages,
    });
    return redirectPicker(campaignId);
  } catch (err: unknown) {
    let step = "unknown_step";
    if (isAxiosError(err)) {
      const url = err.config?.url ?? "";
      if (url === FB_TOKEN_URL) {
        step =
          err.config?.method?.toLowerCase() === "post"
            ? "short_token_exchange"
            : "long_token_exchange";
      } else if (url === FB_ME_ACCOUNTS_URL) {
        step = "list_pages";
      }
    }
    logSafeError(step, err);
    return redirectFail("instagram_failed");
  }
}
