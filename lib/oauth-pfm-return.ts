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

const COOKIE = "pfm_return";
const MAX_AGE_SECONDS = 900; // 15 min — ample for an OAuth round-trip

export const PFM_CONFIRM_PARAM = "pfm_confirm_account";

export interface PfmReturn {
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";
  /** Campaign the connect was started from, or null for the /accounts page. */
  campaignId: string | null;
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
  res.cookies.set(COOKIE, JSON.stringify(data), {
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
      return { platform: parsed.platform, campaignId: parsed.campaignId };
    }
  } catch {
    /* malformed cookie — ignore */
  }
  return null;
}

/** Interstitial shown before PFM OAuth — warns about browser session account bleed. */
export function pfmAccountChoiceInterstitial(
  req: NextRequest,
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE",
): NextResponse {
  const label = PFM_PLATFORM_LABELS[platform];
  const continueUrl = new URL(req.url);
  continueUrl.searchParams.set(PFM_CONFIRM_PARAM, "1");
  const href = `${continueUrl.pathname}${continueUrl.search}`.replaceAll(
    "&",
    "&amp;",
  );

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
      a { display: inline-flex; align-items: center; justify-content: center; min-height: 40px; padding: 0 16px; border-radius: 8px; background: #111827; color: #fff; text-decoration: none; font-size: 14px; font-weight: 600; }
    </style>
  </head>
  <body>
    <main>
      <h1>Confirm the ${label} account first</h1>
      <p>Post for Me may use the ${label} account already signed in to this browser. If that is not the account you want to connect, close this popup, switch accounts or use a private window, then start Connect again.</p>
      <p>Already connected this ${label} account? It lives under <strong>Accounts</strong> — reconnecting shows no new login screen. To add a <em>different</em> ${label} account, sign in as that account or use a private window first.</p>
      <a href="${href}">Continue to ${label}</a>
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
  if (!raw) return "/accounts";
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("://") ||
    trimmed.includes("@") ||
    trimmed.includes("\\")
  ) {
    return "/accounts";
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
    returnUrlBase: safePfmReturnUrl(searchParams.get("returnUrl")),
    providerAccountIds: parsePfmAccountIds(searchParams),
    isExplicitFailure,
    providerError: searchParams.get("error"),
  };
}
