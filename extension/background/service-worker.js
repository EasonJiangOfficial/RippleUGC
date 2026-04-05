// ── RippleUGC Warmup Bot — Background Service Worker ──

const DEFAULT_API_BASE = "https://www.rippleugc.com";
const POLL_ALARM_NAME = "rippleugc-poll";
const POLL_INTERVAL_MIN = 5;

const PLATFORM_URLS = {
  instagram: "https://www.instagram.com/reels/",
  tiktok: "https://www.tiktok.com/foryou",
};

// ── State ──
let activeSession = null;

// ── Helpers ──
async function getSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.get(
      ["apiKey", "apiBase", "duration", "intensity", "instagramEnabled", "tiktokEnabled"],
      (data) => {
        resolve({
          apiKey: (data.apiKey || "").replace(/[^\x20-\x7E]/g, "") || null,
          apiBase: (data.apiBase || DEFAULT_API_BASE).replace(/\/+$/, "").replace("://rippleugc.com", "://www.rippleugc.com"),
          duration: parseInt(data.duration, 10) || 10,
          intensity: data.intensity || "medium",
          instagramEnabled: data.instagramEnabled !== false,
          tiktokEnabled: data.tiktokEnabled !== false,
        });
      }
    );
  });
}

async function apiRequest(path, options = {}) {
  const settings = await getSettings();
  if (!settings.apiKey) throw new Error("Not authenticated");

  const url = `${settings.apiBase}${path}`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${settings.apiKey}`,
    ...options.headers,
  };

  const response = await fetch(url, { ...options, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `Request failed (${response.status})`);
  }
  return response.json();
}

function notify(title, message) {
  chrome.notifications.create({
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title,
    message,
  });
}

// ── Install ──
chrome.runtime.onInstalled.addListener(() => {
  // Set default settings
  chrome.storage.local.get(["duration", "intensity", "instagramEnabled", "tiktokEnabled", "apiBase"], (data) => {
    const defaults = {};
    if (data.duration === undefined) defaults.duration = "10";
    if (data.intensity === undefined) defaults.intensity = "medium";
    if (data.instagramEnabled === undefined) defaults.instagramEnabled = true;
    if (data.tiktokEnabled === undefined) defaults.tiktokEnabled = true;
    if (data.apiBase === undefined) defaults.apiBase = DEFAULT_API_BASE;

    if (Object.keys(defaults).length > 0) {
      chrome.storage.local.set(defaults);
    }
  });

  // Start polling alarm
  chrome.alarms.create(POLL_ALARM_NAME, {
    delayInMinutes: 1,
    periodInMinutes: POLL_INTERVAL_MIN,
  });

  console.log("[RippleUGC] Extension installed, polling alarm set.");
});

// ── Alarms ──
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === POLL_ALARM_NAME) {
    await pollUpcomingPosts();
    return;
  }

  // Warmup alarms: "warmup-pre-{id}" or "warmup-post-{id}"
  if (alarm.name.startsWith("warmup-pre-") || alarm.name.startsWith("warmup-post-")) {
    const settings = await getSettings();
    if (!settings.apiKey) return;

    // Determine which platforms to warm up
    const platforms = [];
    if (settings.instagramEnabled) platforms.push("instagram");
    if (settings.tiktokEnabled) platforms.push("tiktok");
    if (platforms.length === 0) return;

    const platform = platforms.length === 2 ? "both" : platforms[0];
    await startWarmup(platform, settings.duration, settings.intensity);
  }

  // Session timeout alarm
  if (alarm.name === "session-timeout") {
    await stopWarmup();
  }
});

async function pollUpcomingPosts() {
  try {
    const settings = await getSettings();
    if (!settings.apiKey) return;

    const data = await apiRequest("/api/engagement/upcoming");
    const posts = data.posts || [];

    // Clear existing warmup alarms
    const allAlarms = await chrome.alarms.getAll();
    for (const alarm of allAlarms) {
      if (alarm.name.startsWith("warmup-")) {
        await chrome.alarms.clear(alarm.name);
      }
    }

    // Set new alarms for upcoming posts
    for (const post of posts) {
      const scheduledAt = new Date(post.scheduledAt).getTime();
      const now = Date.now();

      // Pre-post warmup: 5 minutes before scheduled time
      const preTime = scheduledAt - 5 * 60 * 1000;
      if (preTime > now) {
        chrome.alarms.create(`warmup-pre-${post.id}`, {
          when: preTime,
        });
      }

      // Post-publish warmup: 5 minutes after scheduled time
      const postTime = scheduledAt + 5 * 60 * 1000;
      if (postTime > now) {
        chrome.alarms.create(`warmup-post-${post.id}`, {
          when: postTime,
        });
      }
    }

    console.log(`[RippleUGC] Polled ${posts.length} upcoming posts, alarms set.`);
  } catch (err) {
    console.error("[RippleUGC] Poll error:", err.message);
  }
}

// ── Warmup Control ──
async function startWarmup(platform, duration, intensity) {
  if (activeSession) {
    console.log("[RippleUGC] Session already active, skipping.");
    return { status: "already_active" };
  }

  const platforms = platform === "both" ? ["instagram", "tiktok"] : [platform];
  const firstPlatform = platforms[0];
  const url = PLATFORM_URLS[firstPlatform];

  if (!url) {
    console.error("[RippleUGC] Unknown platform:", firstPlatform);
    return { status: "error", error: "Unknown platform" };
  }

  // Open tab
  const tab = await chrome.tabs.create({ url, active: false });

  activeSession = {
    active: true,
    platform,
    tabId: tab.id,
    platforms,
    currentPlatformIndex: 0,
    duration,
    intensity,
    startedAt: Date.now(),
    watched: 0,
    liked: 0,
    commented: 0,
  };

  // Set session timeout alarm
  chrome.alarms.create("session-timeout", {
    delayInMinutes: duration,
  });

  // Wait for tab to load, then send engagement message
  chrome.tabs.onUpdated.addListener(function onTabReady(tabId, changeInfo) {
    if (tabId === tab.id && changeInfo.status === "complete") {
      chrome.tabs.onUpdated.removeListener(onTabReady);
      chrome.tabs.sendMessage(tab.id, {
        type: "START_ENGAGEMENT",
        platform: firstPlatform,
        duration,
        intensity,
      });
    }
  });

  notify("Warmup Started", `${platform} warmup running for ${duration} minutes.`);
  console.log(`[RippleUGC] Warmup started: ${platform}, ${duration}min, ${intensity}`);

  return { status: "started" };
}

async function stopWarmup() {
  if (!activeSession) return { status: "no_session" };

  const session = { ...activeSession };

  // Stop content script
  try {
    await chrome.tabs.sendMessage(session.tabId, { type: "STOP_ENGAGEMENT" });
  } catch {
    // Tab may already be closed
  }

  // Close tab
  try {
    await chrome.tabs.remove(session.tabId);
  } catch {
    // Tab may already be closed
  }

  // Clear timeout alarm
  await chrome.alarms.clear("session-timeout");

  // Log session to API
  try {
    await apiRequest("/api/engagement/session", {
      method: "POST",
      body: JSON.stringify({
        platform: session.platform,
        duration: Math.floor((Date.now() - session.startedAt) / 1000),
        watched: session.watched,
        liked: session.liked,
        commented: session.commented,
        intensity: session.intensity,
      }),
    });
  } catch (err) {
    console.error("[RippleUGC] Failed to log session:", err.message);
  }

  // Save to local history
  const historyEntry = {
    date: new Date().toISOString(),
    platform: session.platform,
    watched: session.watched,
    liked: session.liked,
    commented: session.commented,
    durationSec: Math.floor((Date.now() - session.startedAt) / 1000),
  };

  chrome.storage.local.get(["sessionHistory"], (data) => {
    const history = data.sessionHistory || [];
    history.push(historyEntry);
    // Keep only last 50 sessions
    const trimmed = history.slice(-50);
    chrome.storage.local.set({ sessionHistory: trimmed });
  });

  activeSession = null;

  notify("Warmup Complete", `${session.platform} warmup finished. ${session.watched} videos watched.`);
  console.log("[RippleUGC] Warmup stopped and logged.");

  // Notify popup
  chrome.runtime.sendMessage({ type: "SESSION_COMPLETE" }).catch(() => {});

  return { status: "stopped" };
}

// ── Message Handling ──
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message.type) {
    case "START_WARMUP": {
      startWarmup(message.platform, message.duration, message.intensity).then(sendResponse);
      return true; // async
    }
    case "STOP_WARMUP": {
      stopWarmup().then(sendResponse);
      return true;
    }
    case "GET_SESSION": {
      sendResponse(activeSession || { active: false });
      return false;
    }
    case "ENGAGEMENT_UPDATE": {
      // Content script reporting actions
      if (activeSession) {
        if (message.action === "watch") activeSession.watched += 1;
        if (message.action === "like") activeSession.liked += 1;
        if (message.action === "comment") activeSession.commented += 1;

        // Forward update to popup
        chrome.runtime.sendMessage({
          type: "SESSION_UPDATE",
          session: { ...activeSession },
        }).catch(() => {});
      }
      sendResponse({ status: "ok" });
      return false;
    }
    case "API_REQUEST": {
      // Proxy API calls from popup to bypass CORS
      (async () => {
        try {
          const settings = await getSettings();
          const apiKey = message.apiKeyOverride || settings.apiKey;
          if (!apiKey) {
            sendResponse({ error: "Not authenticated" });
            return;
          }
          const url = `${settings.apiBase}${message.path}`;
          const headers = {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          };
          const fetchOpts = { method: message.options?.method || "GET", headers };
          if (message.options?.body) fetchOpts.body = message.options.body;
          const response = await fetch(url, fetchOpts);
          if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            sendResponse({ error: body.error || `Request failed (${response.status})` });
            return;
          }
          const data = await response.json();
          sendResponse({ data });
        } catch (err) {
          sendResponse({ error: err.message });
        }
      })();
      return true; // async
    }
    default:
      return false;
  }
});

// ── Tab Close Detection ──
chrome.tabs.onRemoved.addListener((tabId) => {
  if (activeSession && activeSession.tabId === tabId) {
    console.log("[RippleUGC] Warmup tab closed externally, stopping session.");
    const session = { ...activeSession };
    activeSession = null;
    chrome.alarms.clear("session-timeout");

    // Log abbreviated session
    const historyEntry = {
      date: new Date().toISOString(),
      platform: session.platform,
      watched: session.watched,
      liked: session.liked,
      commented: session.commented,
      durationSec: Math.floor((Date.now() - session.startedAt) / 1000),
    };

    chrome.storage.local.get(["sessionHistory"], (data) => {
      const history = data.sessionHistory || [];
      history.push(historyEntry);
      chrome.storage.local.set({ sessionHistory: history.slice(-50) });
    });

    chrome.runtime.sendMessage({ type: "SESSION_COMPLETE" }).catch(() => {});
  }
});

console.log("[RippleUGC] Service worker loaded.");
