/**
 * Opens the OAuth flow in a centered popup window.
 *
 * Why a popup instead of same-tab redirect?
 * When a user connects multiple Instagram/TikTok accounts across campaigns,
 * the browser's existing cookies auto-select the logged-in account.
 * A popup gives the user a separate context to log out / switch accounts
 * before authorizing. Combined with force-auth params on the OAuth URL,
 * this ensures they can pick which account to connect.
 *
 * The popup navigates to /api/oauth/<platform>, which redirects to the
 * platform's authorize page. After the callback completes, the callback
 * route closes the popup and signals the opener via postMessage.
 */

const POPUP_WIDTH = 500;
const POPUP_HEIGHT = 700;

export function openOAuthPopup(url: string): Window | null {
  const left = Math.round(window.screenX + (window.innerWidth - POPUP_WIDTH) / 2);
  const top = Math.round(window.screenY + (window.innerHeight - POPUP_HEIGHT) / 2);

  return window.open(
    url,
    "oauth_popup",
    `width=${POPUP_WIDTH},height=${POPUP_HEIGHT},left=${left},top=${top},toolbar=no,menubar=no,location=yes,status=no`,
  );
}
