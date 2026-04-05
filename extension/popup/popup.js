// ── Constants ──
const DEFAULT_API_BASE = "https://www.rippleugc.com";
const POLL_INTERVAL_MS = 5 * 60 * 1000;

// ── DOM References ──
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const els = {
  loginSection: $("#login-section"),
  mainSection: $("#main-section"),
  apiKeyInput: $("#api-key-input"),
  connectBtn: $("#connect-btn"),
  loginError: $("#login-error"),
  userName: $("#user-name"),
  userEmail: $("#user-email"),
  statusBadge: $("#status-badge"),
  statusText: $("#status-text"),
  startWarmupBtn: $("#start-warmup-btn"),
  stopWarmupBtn: $("#stop-warmup-btn"),
  activeSession: $("#active-session"),
  sessionPlatform: $("#session-platform"),
  sessionElapsed: $("#session-elapsed"),
  statWatched: $("#stat-watched"),
  statLiked: $("#stat-liked"),
  statCommented: $("#stat-commented"),
  durationSelect: $("#duration-select"),
  intensitySelect: $("#intensity-select"),
  toggleInstagram: $("#toggle-instagram"),
  toggleTiktok: $("#toggle-tiktok"),
  apiBaseInput: $("#api-base-input"),
  historyList: $("#history-list"),
  disconnectLink: $("#disconnect-link"),
  loadingOverlay: $("#loading-overlay"),
};

// ── State ──
let state = {
  apiKey: null,
  apiBase: DEFAULT_API_BASE,
  user: null,
  selectedPlatform: "both",
  sessionActive: false,
  elapsedTimer: null,
};

// ── Helpers ──
function showLoading() {
  els.loadingOverlay.classList.remove("hidden");
}

function hideLoading() {
  els.loadingOverlay.classList.add("hidden");
}

function showError(msg) {
  els.loginError.textContent = msg;
  els.loginError.classList.remove("hidden");
}

function hideError() {
  els.loginError.classList.add("hidden");
}

function showSection(section) {
  els.loginSection.classList.add("hidden");
  els.mainSection.classList.add("hidden");
  section.classList.remove("hidden");
}

async function apiRequest(path, options = {}) {
  // Route all API calls through the background service worker to bypass CORS
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(
      {
        type: "API_REQUEST",
        path,
        options: { method: options.method, body: options.body },
        apiKeyOverride: state.apiKey || undefined,
      },
      (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (response && response.error) {
          reject(new Error(response.error));
          return;
        }
        resolve(response.data);
      }
    );
  });
}

function formatElapsed(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatDate(dateStr) {
  const d = new Date(dateStr);
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

// ── Storage ──
async function loadSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.get(
      ["apiKey", "apiBase", "duration", "intensity", "instagramEnabled", "tiktokEnabled"],
      (data) => {
        if (data.apiKey) state.apiKey = data.apiKey.replace(/[^\x20-\x7E]/g, "");
        if (data.apiBase) state.apiBase = data.apiBase.replace("://rippleugc.com", "://www.rippleugc.com");
        if (data.duration) els.durationSelect.value = data.duration;
        if (data.intensity) els.intensitySelect.value = data.intensity;
        if (data.instagramEnabled !== undefined) els.toggleInstagram.checked = data.instagramEnabled;
        if (data.tiktokEnabled !== undefined) els.toggleTiktok.checked = data.tiktokEnabled;
        els.apiBaseInput.value = state.apiBase;
        resolve();
      }
    );
  });
}

function saveSetting(key, value) {
  chrome.storage.local.set({ [key]: value });
}

async function loadHistory() {
  return new Promise((resolve) => {
    chrome.storage.local.get(["sessionHistory"], (data) => {
      resolve(data.sessionHistory || []);
    });
  });
}

// ── Render ──
function renderHistory(sessions) {
  if (!sessions.length) {
    els.historyList.innerHTML = '<p class="empty-state">No sessions yet</p>';
    return;
  }

  const recent = sessions.slice(-5).reverse();
  els.historyList.innerHTML = recent
    .map(
      (s) => `
      <div class="history-item">
        <div>
          <div class="history-platform">${s.platform}</div>
          <div class="history-date">${formatDate(s.date)}</div>
        </div>
        <div class="history-actions">
          ${s.watched}w / ${s.liked}l / ${s.commented}c
        </div>
      </div>`
    )
    .join("");
}

function updateSessionUI(session) {
  if (!session || !session.active) {
    els.activeSession.classList.add("hidden");
    els.startWarmupBtn.disabled = false;
    state.sessionActive = false;
    if (state.elapsedTimer) {
      clearInterval(state.elapsedTimer);
      state.elapsedTimer = null;
    }
    return;
  }

  state.sessionActive = true;
  els.activeSession.classList.remove("hidden");
  els.startWarmupBtn.disabled = true;
  els.sessionPlatform.textContent = session.platform || "—";
  els.statWatched.textContent = session.watched || 0;
  els.statLiked.textContent = session.liked || 0;
  els.statCommented.textContent = session.commented || 0;

  // Elapsed timer
  if (state.elapsedTimer) clearInterval(state.elapsedTimer);
  const startTime = session.startedAt || Date.now();
  function tick() {
    const elapsed = Math.floor((Date.now() - startTime) / 1000);
    els.sessionElapsed.textContent = formatElapsed(elapsed);
  }
  tick();
  state.elapsedTimer = setInterval(tick, 1000);
}

function updateStatus(upcoming) {
  if (state.sessionActive) {
    els.statusBadge.className = "status-badge active";
    els.statusText.textContent = "Warmup active...";
    return;
  }

  if (upcoming && upcoming.length > 0) {
    const next = new Date(upcoming[0].scheduledAt);
    const diffMin = Math.max(0, Math.round((next - Date.now()) / 60000));
    els.statusBadge.className = "status-badge upcoming";
    els.statusText.textContent = `Next warmup in ${diffMin} min`;
  } else {
    els.statusBadge.className = "status-badge idle";
    els.statusText.textContent = "No upcoming posts";
  }
}

// ── API ──
async function fetchUserInfo() {
  try {
    const user = await apiRequest("/api/engagement/me");
    state.user = user;
    els.userName.textContent = user.name || "User";
    els.userEmail.textContent = user.email || "";
    return user;
  } catch (err) {
    console.error("[RippleUGC] Failed to fetch user:", err);
    throw err;
  }
}

async function fetchUpcoming() {
  try {
    const data = await apiRequest("/api/engagement/upcoming");
    return data.posts || [];
  } catch (err) {
    console.error("[RippleUGC] Failed to fetch upcoming:", err);
    return [];
  }
}

async function fetchActiveSession() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "GET_SESSION" }, (response) => {
      resolve(response || { active: false });
    });
  });
}

// ── Actions ──
async function handleConnect() {
  const apiKey = els.apiKeyInput.value.trim().replace(/[^\x20-\x7E]/g, "");
  if (!apiKey) {
    showError("Please enter your API key.");
    return;
  }

  hideError();
  showLoading();
  state.apiKey = apiKey;

  try {
    await fetchUserInfo();
    saveSetting("apiKey", apiKey);
    await initMainSection();
    showSection(els.mainSection);
  } catch (err) {
    state.apiKey = null;
    showError(err.message || "Invalid API key. Please try again.");
  } finally {
    hideLoading();
  }
}

async function handleStartWarmup() {
  const platform = state.selectedPlatform;
  const duration = parseInt(els.durationSelect.value, 10);
  const intensity = els.intensitySelect.value;

  els.startWarmupBtn.disabled = true;

  chrome.runtime.sendMessage(
    {
      type: "START_WARMUP",
      platform,
      duration,
      intensity,
    },
    (response) => {
      if (response && response.status === "started") {
        updateSessionUI({ active: true, platform, startedAt: Date.now(), watched: 0, liked: 0, commented: 0 });
      } else {
        els.startWarmupBtn.disabled = false;
      }
    }
  );
}

function handleStopWarmup() {
  chrome.runtime.sendMessage({ type: "STOP_WARMUP" }, () => {
    updateSessionUI(null);
  });
}

async function handleDisconnect() {
  state.apiKey = null;
  state.user = null;
  chrome.storage.local.remove(["apiKey"]);
  showSection(els.loginSection);
}

// ── Init ──
async function initMainSection() {
  const [upcoming, session, history] = await Promise.all([
    fetchUpcoming(),
    fetchActiveSession(),
    loadHistory(),
  ]);
  updateStatus(upcoming);
  updateSessionUI(session);
  renderHistory(history);
}

async function init() {
  await loadSettings();

  // Collapsible sections
  $$(".collapsible-header").forEach((header) => {
    header.addEventListener("click", () => {
      header.closest(".collapsible").classList.toggle("open");
    });
  });

  // Platform selector
  $$(".platform-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $$(".platform-btn").forEach((b) => b.classList.remove("selected"));
      btn.classList.add("selected");
      state.selectedPlatform = btn.dataset.platform;
    });
  });

  // Event listeners
  els.connectBtn.addEventListener("click", handleConnect);
  els.apiKeyInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") handleConnect();
  });
  els.startWarmupBtn.addEventListener("click", handleStartWarmup);
  els.stopWarmupBtn.addEventListener("click", handleStopWarmup);
  els.disconnectLink.addEventListener("click", (e) => {
    e.preventDefault();
    handleDisconnect();
  });

  // Settings listeners
  els.durationSelect.addEventListener("change", () => {
    saveSetting("duration", els.durationSelect.value);
  });
  els.intensitySelect.addEventListener("change", () => {
    saveSetting("intensity", els.intensitySelect.value);
  });
  els.toggleInstagram.addEventListener("change", () => {
    saveSetting("instagramEnabled", els.toggleInstagram.checked);
  });
  els.toggleTiktok.addEventListener("change", () => {
    saveSetting("tiktokEnabled", els.toggleTiktok.checked);
  });
  els.apiBaseInput.addEventListener("change", () => {
    const val = els.apiBaseInput.value.trim().replace(/\/+$/, "") || DEFAULT_API_BASE;
    state.apiBase = val;
    saveSetting("apiBase", val);
  });

  // Check auth state
  if (state.apiKey) {
    showLoading();
    try {
      await fetchUserInfo();
      await initMainSection();
      showSection(els.mainSection);
    } catch {
      // API key expired or invalid — show login
      chrome.storage.local.remove(["apiKey"]);
      state.apiKey = null;
      showSection(els.loginSection);
    } finally {
      hideLoading();
    }
  } else {
    showSection(els.loginSection);
  }

  // Listen for session updates from background
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === "SESSION_UPDATE") {
      updateSessionUI(message.session);
    }
    if (message.type === "SESSION_COMPLETE") {
      updateSessionUI(null);
      loadHistory().then(renderHistory);
    }
  });
}

document.addEventListener("DOMContentLoaded", init);
