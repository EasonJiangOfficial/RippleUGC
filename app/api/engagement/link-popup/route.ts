/**
 * GET /api/engagement/link-popup?platform=INSTAGRAM&accountId=xxx
 *
 * Renders a small HTML page that:
 * 1. Asks the Cookie Bridge extension to clear platform cookies
 * 2. Redirects to the platform login page
 * 3. After login, polls for session cookies via the extension
 * 4. Sends cookies back to the opener via postMessage
 * 5. Closes itself
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const platform = req.nextUrl.searchParams.get("platform")?.toUpperCase();
  const accountId = req.nextUrl.searchParams.get("accountId") ?? "";
  const extensionId = process.env.NEXT_PUBLIC_COOKIE_BRIDGE_EXTENSION_ID ?? "";

  if (!platform || !["INSTAGRAM", "TIKTOK"].includes(platform)) {
    return NextResponse.json({ error: "Invalid platform" }, { status: 400 });
  }

  // Validate accountId belongs to the authenticated user
  if (accountId) {
    const account = await prisma.connectedAccount.findFirst({
      where: { id: accountId, userId: userId! },
    });
    if (!account) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }
  }

  const loginUrl =
    platform === "INSTAGRAM"
      ? "https://www.instagram.com/accounts/login/"
      : "https://www.tiktok.com/login";

  const domain = platform === "INSTAGRAM" ? "instagram.com" : "tiktok.com";
  const requiredCookie = "sessionid";

  // The inline <script> must carry the per-request CSP nonce middleware.ts
  // injects on x-nonce — the nonce-based CSP no longer allows 'unsafe-inline',
  // so without this the browser blocks the popup script (audit codex review).
  const nonce = req.headers.get("x-nonce") ?? "";
  const nonceAttr = nonce ? ` nonce="${nonce.replace(/"/g, "")}"` : "";

  const html = `<!DOCTYPE html>
<html>
<head><title>Linking account...</title></head>
<body style="font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#09090b;color:#fff;">
<div id="status" style="text-align:center;">
  <p>Preparing login...</p>
</div>
<script${nonceAttr}>
const EXTENSION_ID = ${JSON.stringify(extensionId)};
const DOMAIN = ${JSON.stringify(domain)};
const LOGIN_URL = ${JSON.stringify(loginUrl)};
const REQUIRED = ${JSON.stringify(requiredCookie)};
const ACCOUNT_ID = ${JSON.stringify(accountId)};
const PLATFORM = ${JSON.stringify(platform)};

const status = document.getElementById("status");

function msg(text) { status.textContent = text; }

async function clearCookies() {
  return new Promise((resolve) => {
    if (!chrome?.runtime) { resolve(); return; }
    chrome.runtime.sendMessage(EXTENSION_ID, { action: "clearCookies", domain: DOMAIN }, () => resolve());
  });
}

async function getCookies() {
  return new Promise((resolve) => {
    if (!chrome?.runtime) { resolve(null); return; }
    chrome.runtime.sendMessage(EXTENSION_ID, { action: "getCookies", domain: DOMAIN }, (resp) => {
      resolve(resp?.cookies || null);
    });
  });
}

async function run() {
  if (!chrome?.runtime) {
    msg("Cookie Bridge extension not detected. Please install it first.");
    return;
  }

  msg("Clearing previous session...");
  await clearCookies();

  msg("Redirecting to login...");
  await new Promise(r => setTimeout(r, 500));
  window.location.href = LOGIN_URL;
}

// After redirect back from login, poll for cookies
if (window.location.hostname !== "localhost" && !window.location.hostname.includes("rippleugc")) {
  // We're on instagram.com/tiktok.com now — this script won't run there
} else if (document.referrer.includes(DOMAIN) || window.location.search.includes("from_login")) {
  // Returned from login — should not happen since we redirect away
}

// Check if we already have cookies (user came back after logging in via browser back)
// This handles the case where the popup is still open
let pollCount = 0;
const pollInterval = setInterval(async () => {
  pollCount++;
  if (pollCount > 300) { // 5 min timeout
    clearInterval(pollInterval);
    msg("Timed out. Please close this window and try again.");
    return;
  }

  const cookies = await getCookies();
  if (!cookies) return;

  const hasSession = cookies.some(c => c.name === REQUIRED);
  if (!hasSession) return;

  clearInterval(pollInterval);

  // Send cookies back to opener
  try {
    if (window.opener && !window.opener.closed) {
      window.opener.postMessage({
        type: "cookie_link_complete",
        platform: PLATFORM,
        accountId: ACCOUNT_ID,
        cookies: cookies.map(c => ({ name: c.name, value: c.value, domain: c.domain, path: c.path })),
      }, ${JSON.stringify(process.env.NEXTAUTH_URL ?? "")});
      msg("Linked! Closing...");
      setTimeout(() => window.close(), 500);
    } else {
      msg("Session captured! You can close this window.");
    }
  } catch {
    msg("Session captured! You can close this window.");
  }
}, 1000);

run();
</script>
</body>
</html>`;

  return new NextResponse(html, {
    headers: { "Content-Type": "text/html" },
  });
}
