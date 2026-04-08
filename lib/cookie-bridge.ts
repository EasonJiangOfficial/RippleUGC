/**
 * Cookie Bridge — client-side helper to communicate with the
 * RippleUGC Cookie Bridge Chrome extension.
 *
 * The extension reads HttpOnly cookies (like sessionid) that
 * JavaScript on the page cannot access.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const chrome: any;

// This ID changes between dev (unpacked) and published versions.
// For dev: load the extension unpacked and check chrome://extensions for the ID.
// For prod: publish to Chrome Web Store and hardcode the stable ID.
const EXTENSION_ID = process.env.NEXT_PUBLIC_COOKIE_BRIDGE_EXTENSION_ID ?? "";

export interface BridgeCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
}

interface CookieResponse {
  cookies?: BridgeCookie[];
  error?: string;
}

/**
 * Synchronous pre-check — only verifies the browser supports the API.
 * Use `checkExtensionReachable()` for a real ping.
 */
export function isExtensionAvailable(): boolean {
  return (
    typeof chrome !== "undefined" &&
    !!chrome.runtime &&
    !!EXTENSION_ID
  );
}

/**
 * Actually ping the extension to confirm it's installed and responding.
 * Returns true if the extension replies within 2 seconds.
 */
export function checkExtensionReachable(): Promise<boolean> {
  return new Promise((resolve) => {
    if (!isExtensionAvailable()) {
      resolve(false);
      return;
    }
    const timeout = setTimeout(() => resolve(false), 2000);
    try {
      chrome.runtime.sendMessage(
        EXTENSION_ID,
        { action: "ping" },
        (response: any) => {
          clearTimeout(timeout);
          if (chrome.runtime.lastError || !response) {
            resolve(false);
            return;
          }
          resolve(true);
        }
      );
    } catch {
      clearTimeout(timeout);
      resolve(false);
    }
  });
}

/**
 * Clear all cookies for a domain via the extension.
 */
export function clearCookiesViaExtension(domain: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!isExtensionAvailable()) {
      resolve(false);
      return;
    }
    try {
      chrome.runtime.sendMessage(
        EXTENSION_ID,
        { action: "clearCookies", domain },
        (response: any) => {
          if (chrome.runtime.lastError || !response) {
            resolve(false);
            return;
          }
          resolve(!!response.success);
        }
      );
    } catch {
      resolve(false);
    }
  });
}

/**
 * Request cookies for a domain from the extension.
 * Returns null if the extension is not installed.
 */
export function getCookiesFromExtension(
  domain: string
): Promise<BridgeCookie[] | null> {
  return new Promise((resolve) => {
    if (!isExtensionAvailable()) {
      resolve(null);
      return;
    }

    try {
      chrome.runtime.sendMessage(
        EXTENSION_ID,
        { action: "getCookies", domain },
        (response: CookieResponse | undefined) => {
          if (chrome.runtime.lastError || !response) {
            resolve(null);
            return;
          }
          if (response.error) {
            console.error("[cookie-bridge]", response.error);
            resolve(null);
            return;
          }
          resolve(response.cookies ?? null);
        }
      );
    } catch {
      resolve(null);
    }
  });
}
