/**
 * RippleUGC Cookie Bridge — Background Service Worker
 *
 * Listens for messages from rippleugc.com and handles:
 * - getCookies: returns all cookies for a domain (including HttpOnly)
 * - clearCookies: removes all cookies for a domain (for account switching)
 *
 * No popup, no content scripts, no UI.
 */

const ALLOWED_DOMAINS = ["instagram.com", "tiktok.com"];

chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  // Ping check — used by the app to detect if extension is installed
  if (message.action === "ping") {
    sendResponse({ pong: true });
    return true;
  }

  const domain = message.domain;
  if (!domain || !ALLOWED_DOMAINS.some((d) => domain.includes(d))) {
    sendResponse({ error: "Invalid domain" });
    return true;
  }

  if (message.action === "getCookies") {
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

    return true;
  }

  if (message.action === "clearCookies") {
    chrome.cookies.getAll({ domain }, (cookies) => {
      if (chrome.runtime.lastError) {
        sendResponse({ error: chrome.runtime.lastError.message });
        return;
      }

      let pending = cookies.length;
      if (pending === 0) {
        sendResponse({ success: true });
        return;
      }

      for (const cookie of cookies) {
        const protocol = cookie.secure ? "https://" : "http://";
        const cookieDomain = cookie.domain.startsWith(".")
          ? cookie.domain.slice(1)
          : cookie.domain;
        const url = `${protocol}${cookieDomain}${cookie.path}`;

        chrome.cookies.remove({ url, name: cookie.name }, () => {
          pending--;
          if (pending === 0) {
            sendResponse({ success: true });
          }
        });
      }
    });

    return true;
  }

  sendResponse({ error: "Unknown action" });
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  console.log("[RippleUGC Cookie Bridge] Installed and ready.");
});
