/**
 * RippleUGC Cookie Bridge — Background Service Worker
 *
 * Listens for messages from rippleugc.com and returns cookies for
 * Instagram/TikTok domains. This is the only file in the extension.
 * No popup, no content scripts, no UI.
 */

const ALLOWED_DOMAINS = ["instagram.com", "tiktok.com"];

chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  // Only respond to getCookies requests
  if (message.action !== "getCookies") return;

  const domain = message.domain;
  if (!domain || !ALLOWED_DOMAINS.some((d) => domain.includes(d))) {
    sendResponse({ error: "Invalid domain" });
    return true;
  }

  chrome.cookies.getAll({ domain }, (cookies) => {
    if (chrome.runtime.lastError) {
      sendResponse({ error: chrome.runtime.lastError.message });
      return;
    }

    const formatted = cookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      httpOnly: c.httpOnly,
      secure: c.secure,
      sameSite: c.sameSite,
    }));

    sendResponse({ cookies: formatted });
  });

  return true; // Keep channel open for async response
});

// Log install
chrome.runtime.onInstalled.addListener(() => {
  console.log("[RippleUGC Cookie Bridge] Installed and ready.");
});
