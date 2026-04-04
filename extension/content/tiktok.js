// ── RippleUGC — TikTok Engagement Content Script ──

(function () {
  "use strict";

  const LOG_PREFIX = "[RippleUGC]";

  // ── Comment Pool ──
  const COMMENT_POOL = [
    "\u{1F525}",
    "love this!",
    "so good \u{1F60D}",
    "this is everything",
    "need more of this",
    "obsessed",
    "yesss \u{1F64C}",
    "this >>",
    "literally me",
    "iconic",
    "the way I screamed \u{1F602}",
    "no because this is so true",
    "saving this",
    "this is fire \u{1F525}",
    "okay but why is this so relatable",
    "W content",
    "absolute banger",
    "chef's kiss \u{1F90C}",
    "main character energy",
    "can't stop watching this",
  ];

  // ── Session State ──
  let sessionActive = false;
  let sessionSettings = { duration: 10, intensity: "medium" };
  let sessionStartTime = 0;
  let progressTimer = null;
  let breakTimer = null;
  let videosWatched = 0;
  let videosLiked = 0;
  let videosCommented = 0;
  let videosCopied = 0;
  let videosReposted = 0;
  let videosFollowed = 0;
  let followsThisSession = 0;
  const MAX_FOLLOWS_PER_SESSION = 3;
  let usedComments = new Set();
  let lastVideoLiked = false;
  let consecutiveLikes = 0;

  // ── Utilities ──

  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  function warn(...args) {
    console.warn(LOG_PREFIX, ...args);
  }

  function randomBetween(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  function randomFloat(min, max) {
    return Math.random() * (max - min) + min;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function randomSleep(minMs, maxMs) {
    return sleep(randomBetween(minMs, maxMs));
  }

  function shouldDo(probability) {
    return Math.random() < probability;
  }

  function getSessionElapsedMs() {
    return Date.now() - sessionStartTime;
  }

  function getSessionDurationMs() {
    return sessionSettings.duration * 60 * 1000;
  }

  function isSessionExpired() {
    return getSessionElapsedMs() >= getSessionDurationMs();
  }

  function sendUpdate(action) {
    try {
      chrome.runtime.sendMessage({ type: "ENGAGEMENT_UPDATE", action });
    } catch (err) {
      warn("Failed to send update:", err.message);
    }
  }

  function sendProgress() {
    try {
      chrome.runtime.sendMessage({
        type: "ENGAGEMENT_PROGRESS",
        watched: videosWatched,
        liked: videosLiked,
        commented: videosCommented,
        copied: videosCopied,
        reposted: videosReposted,
        followed: videosFollowed,
        elapsed: Math.floor(getSessionElapsedMs() / 1000),
        remaining: Math.max(0, Math.floor((getSessionDurationMs() - getSessionElapsedMs()) / 1000)),
      });
    } catch (err) {
      warn("Failed to send progress:", err.message);
    }
  }

  function getUnusedComment() {
    const available = COMMENT_POOL.filter((c) => !usedComments.has(c));
    if (available.length === 0) {
      usedComments.clear();
      return COMMENT_POOL[randomBetween(0, COMMENT_POOL.length - 1)];
    }
    const comment = available[randomBetween(0, available.length - 1)];
    usedComments.add(comment);
    return comment;
  }

  // ── DOM Selectors (resilient multi-strategy) ──

  function queryMultiple(strategies) {
    for (const selector of strategies) {
      try {
        const el = document.querySelector(selector);
        if (el) return el;
      } catch {
        // invalid selector, skip
      }
    }
    return null;
  }

  function queryAllMultiple(strategies) {
    for (const selector of strategies) {
      try {
        const els = document.querySelectorAll(selector);
        if (els.length > 0) return Array.from(els);
      } catch {
        // invalid selector, skip
      }
    }
    return [];
  }

  function getCurrentVideo() {
    return queryMultiple([
      '[data-e2e="browse-video"] video',
      '[class*="DivVideoContainer"] video',
      '[class*="video-card"] video',
      'video[src]',
      "video",
    ]);
  }

  function getVideoContainer() {
    return queryMultiple([
      '[data-e2e="browse-video"]',
      '[class*="DivVideoContainer"]',
      '[class*="video-card--container"]',
      '[id="app"] [class*="DivContentContainer"]',
    ]);
  }

  function getScrollContainer() {
    return queryMultiple([
      '[data-e2e="recommend-list-item-container"]',
      '[class*="DivBodyContainer"]',
      '[class*="tiktok-feed"]',
      '#app [class*="Container"]',
    ]);
  }

  function getLikeButton() {
    // TikTok like button strategies
    return queryMultiple([
      '[data-e2e="like-icon"]',
      '[data-e2e="browse-like-icon"]',
      'button[aria-label*="Like" i]',
      'span[data-e2e="like-icon"]',
      '[class*="ButtonActionItem"]:first-child',
    ]);
  }

  function isVideoAlreadyLiked() {
    const likeBtn = getLikeButton();
    if (!likeBtn) return false;

    try {
      // Check aria-pressed or fill color of SVG
      if (likeBtn.getAttribute("aria-pressed") === "true") return true;

      const svg = likeBtn.querySelector("svg");
      if (svg) {
        const fill = svg.getAttribute("fill");
        const color = svg.getAttribute("color");
        // TikTok uses red (#fe2c55) for liked state
        if (fill && (fill.includes("fe2c55") || fill.includes("rgb(254"))) return true;
        if (color && (color.includes("fe2c55") || color.includes("rgb(254"))) return true;
      }

      // Check if parent/self has a "liked" class
      const classes = (likeBtn.className || "") + " " + (likeBtn.parentElement?.className || "");
      if (classes.toLowerCase().includes("liked") || classes.toLowerCase().includes("active")) return true;
    } catch {
      // fallback — assume not liked
    }

    return false;
  }

  function getCommentButton() {
    return queryMultiple([
      '[data-e2e="comment-icon"]',
      '[data-e2e="browse-comment-icon"]',
      'button[aria-label*="Comment" i]',
      'span[data-e2e="comment-icon"]',
    ]);
  }

  function getCommentInput() {
    return queryMultiple([
      '[data-e2e="comment-input"] [contenteditable="true"]',
      '[data-e2e="comment-input"] textarea',
      '[data-e2e="comment-input"] input',
      'div[contenteditable="true"][class*="Comment"]',
      '[class*="DivInputEditorContainer"] [contenteditable="true"]',
      'textarea[placeholder*="comment" i]',
    ]);
  }

  function getCommentPostButton() {
    return queryMultiple([
      '[data-e2e="comment-post"]',
      '[data-e2e="comment-post-button"]',
      'button[class*="PostButton"]',
      '[class*="DivPostButton"]',
    ]);
  }

  function checkLoggedIn() {
    // TikTok shows login modals or has a login button when not authenticated
    const loginModal = queryMultiple([
      '[data-e2e="modal-login"]',
      '[class*="LoginModal"]',
      '[id*="login-modal"]',
    ]);
    if (loginModal) return false;

    // Check for a profile/avatar link (logged-in indicator)
    const avatar = queryMultiple([
      '[data-e2e="profile-icon"]',
      'a[href*="/profile"]',
      '[class*="DivAvatarContainer"]',
      'img[class*="ImgAvatar"]',
    ]);
    return !!avatar;
  }

  // ── Core Actions ──

  function getVideoDuration() {
    try {
      const video = getCurrentVideo();
      if (video && video.duration && isFinite(video.duration)) {
        return video.duration * 1000; // ms
      }
    } catch {
      // ignore
    }
    // Fallback: assume 15-60s TikTok video
    return randomBetween(15000, 45000);
  }

  function isVideoPlaying() {
    try {
      const video = getCurrentVideo();
      return video && !video.paused && !video.ended;
    } catch {
      return false;
    }
  }

  function waitForVideoEnd() {
    return new Promise((resolve) => {
      const video = getCurrentVideo();
      if (!video) {
        resolve();
        return;
      }

      const duration = getVideoDuration();
      const maxWait = Math.min(duration + 5000, 120000); // cap at 2 minutes
      let resolved = false;
      let loopCount = 0;

      function done() {
        if (resolved) return;
        resolved = true;
        video.removeEventListener("ended", onEnded);
        video.removeEventListener("seeked", onSeeked);
        clearTimeout(fallbackTimer);
        resolve();
      }

      // TikTok auto-loops — detect when video seeks back to start
      function onSeeked() {
        if (video.currentTime < 1) {
          loopCount++;
          if (loopCount >= 1) {
            done();
          }
        }
      }

      function onEnded() {
        done();
      }

      video.addEventListener("ended", onEnded);
      video.addEventListener("seeked", onSeeked);

      // Fallback: if events never fire, use duration-based timeout
      const fallbackTimer = setTimeout(done, maxWait);
    });
  }

  async function watchCurrentVideo() {
    if (!sessionActive) return;

    const video = getCurrentVideo();
    if (!video) {
      log("No video element found, waiting...");
      await randomSleep(2000, 4000);
      return;
    }

    log("Watching video...");

    // 10% chance: skip early after 3-8 seconds
    if (shouldDo(0.10)) {
      const skipDelay = randomBetween(3000, 8000);
      log(`Quick skip after ${skipDelay}ms`);
      await sleep(skipDelay);
      return;
    }

    // Watch the full video (wait for first loop completion)
    await waitForVideoEnd();

    // 10% chance: let it loop a second time
    if (shouldDo(0.10)) {
      log("Letting video loop again...");
      await waitForVideoEnd();
    }

    // Mark video as watched
    videosWatched++;
    sendUpdate("watch");
    log(`Video watched (total: ${videosWatched})`);

    // Small pause after watching
    await randomSleep(500, 2000);
  }

  async function likeCurrentVideo() {
    if (!sessionActive) return false;

    try {
      if (isVideoAlreadyLiked()) {
        log("Video already liked, skipping");
        return false;
      }

      const likeBtn = getLikeButton();
      if (!likeBtn) {
        log("Like button not found");
        return false;
      }

      // Random delay before liking (human-like hesitation)
      await randomSleep(500, 2000);

      // Click the like button
      likeBtn.click();

      // Sometimes use double-tap on the video instead (30% chance)
      if (shouldDo(0.30)) {
        const video = getCurrentVideo();
        if (video) {
          // Quick double-tap simulation
          video.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        }
      }

      videosLiked++;
      sendUpdate("like");
      log(`Video liked (total: ${videosLiked})`);

      await randomSleep(300, 800);
      return true;
    } catch (err) {
      warn("Like failed:", err.message);
      return false;
    }
  }

  async function commentOnCurrentVideo() {
    if (!sessionActive) return false;

    try {
      const commentText = getUnusedComment();

      // Click comment button to open comment panel
      const commentBtn = getCommentButton();
      if (!commentBtn) {
        log("Comment button not found");
        return false;
      }

      commentBtn.click();
      await randomSleep(1000, 2000);

      // Find and focus the input
      const input = getCommentInput();
      if (!input) {
        log("Comment input not found");
        return false;
      }

      input.focus();
      await randomSleep(300, 600);

      // Type character by character
      for (const char of commentText) {
        if (!sessionActive) return false;

        if (input.tagName === "TEXTAREA" || input.tagName === "INPUT") {
          input.value += char;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          // contenteditable div
          document.execCommand("insertText", false, char);
        }

        // Variable typing speed: 50-150ms per character
        await sleep(randomBetween(50, 150));
      }

      await randomSleep(500, 1500);

      // Submit comment
      const postBtn = getCommentPostButton();
      if (postBtn) {
        postBtn.click();
      } else {
        // Fallback: press Enter
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
        );
      }

      videosCommented++;
      sendUpdate("comment");
      log(`Commented: "${commentText}" (total: ${videosCommented})`);

      // Wait for comment to post
      await randomSleep(1500, 3000);
      return true;
    } catch (err) {
      warn("Comment failed:", err.message);
      return false;
    }
  }

  async function scrollToNextVideo() {
    if (!sessionActive) return;

    try {
      // TikTok FYP: scrolling down one viewport height advances to the next video
      // Try scrolling the specific container first, fall back to window
      const container = getScrollContainer();

      if (container) {
        container.scrollBy({ top: window.innerHeight, behavior: "smooth" });
      } else {
        window.scrollBy({ top: window.innerHeight, behavior: "smooth" });
      }

      // Also try pressing the down arrow key as TikTok supports keyboard nav
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, bubbles: true })
      );

      log("Scrolled to next video");

      // Wait for the scroll animation and new video to load
      await randomSleep(1500, 3000);
    } catch (err) {
      warn("Scroll failed:", err.message);
      await randomSleep(2000, 4000);
    }
  }

  async function visitCreatorProfile() {
    if (!sessionActive) return;

    try {
      const profileLink = queryMultiple([
        '[data-e2e="browse-username"]',
        '[data-e2e="video-author-uniqueid"]',
        'a[href*="/@"]',
        '[class*="AuthorTitle"] a',
      ]);

      if (!profileLink) {
        log("Creator profile link not found, skipping visit");
        return;
      }

      log("Visiting creator profile...");
      profileLink.click();

      // Browse profile for a bit
      await randomSleep(5000, 15000);

      // Scroll down a bit on the profile
      window.scrollBy({ top: randomBetween(200, 600), behavior: "smooth" });
      await randomSleep(3000, 8000);

      // Go back
      window.history.back();
      await randomSleep(2000, 4000);

      log("Returned from creator profile");
    } catch (err) {
      warn("Profile visit failed:", err.message);
      // Try to navigate back to FYP
      try {
        window.history.back();
        await randomSleep(2000, 3000);
      } catch {
        // last resort
      }
    }
  }

  // ── Extra Actions (Copy Link, Repost, Follow) ──

  function getShareButton() {
    return queryMultiple([
      '[data-e2e="share-icon"]',
      '[data-e2e="browse-share-icon"]',
      'button[aria-label*="Share" i]',
      'span[data-e2e="share-icon"]',
    ]);
  }

  /**
   * Copy the link of the current video via the share panel.
   * @returns {Promise<boolean>}
   */
  async function copyLinkOnVideo() {
    if (!sessionActive) return false;

    try {
      const shareBtn = getShareButton();
      if (!shareBtn) {
        log("Share button not found, skipping copy link.");
        return false;
      }

      await randomSleep(300, 800);
      shareBtn.click();
      log("Clicked share button for copy link.");

      // Wait for share panel to appear
      await randomSleep(500, 1000);

      // Find "Copy link" option in the share panel
      const panelItems = document.querySelectorAll(
        'button, [role="button"], [role="menuitem"], [data-e2e="share-copy-link"], a'
      );
      let copyBtn = null;
      for (const item of panelItems) {
        const text = (item.textContent || "").trim().toLowerCase();
        const e2e = (item.getAttribute("data-e2e") || "").toLowerCase();
        if (e2e.includes("copy-link") || text === "copy link" || text.includes("copy link")) {
          copyBtn = item;
          break;
        }
      }

      if (!copyBtn) {
        log("Copy link option not found in share panel.");
        // Close the panel
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await sleep(300);
        return false;
      }

      copyBtn.click();
      log("Copied link.");
      await randomSleep(300, 500);

      // Close share panel if still open
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await sleep(300);

      return true;
    } catch (err) {
      warn("Copy link error:", err.message);
      try {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      } catch { /* ignore */ }
      return false;
    }
  }

  /**
   * Repost the current video via the share panel.
   * @returns {Promise<boolean>}
   */
  async function repostVideo() {
    if (!sessionActive) return false;

    try {
      const shareBtn = getShareButton();
      if (!shareBtn) {
        log("Share button not found, skipping repost.");
        return false;
      }

      await randomSleep(300, 800);
      shareBtn.click();
      log("Clicked share button for repost.");

      await randomSleep(500, 1000);

      // Look for the Repost option in the share panel
      const panelItems = document.querySelectorAll(
        'button, [role="button"], [role="menuitem"], [data-e2e*="repost"], div[class*="Repost"]'
      );
      let repostBtn = null;
      for (const item of panelItems) {
        const text = (item.textContent || "").trim().toLowerCase();
        const e2e = (item.getAttribute("data-e2e") || "").toLowerCase();
        if (e2e.includes("repost") || text === "repost" || text.includes("repost")) {
          repostBtn = item;
          break;
        }
      }

      if (!repostBtn) {
        log("Repost option not found in share panel.");
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await sleep(300);
        return false;
      }

      repostBtn.click();
      log("Reposted video.");
      await randomSleep(300, 500);

      return true;
    } catch (err) {
      warn("Repost error:", err.message);
      try {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      } catch { /* ignore */ }
      return false;
    }
  }

  /**
   * Follow the creator of the current video.
   * @returns {Promise<boolean>}
   */
  async function followCreator() {
    if (!sessionActive) return false;

    try {
      if (followsThisSession >= MAX_FOLLOWS_PER_SESSION) {
        log("Max follows reached for this session, skipping.");
        return false;
      }

      // Find the follow button (+ icon on avatar or "Follow" text button)
      let followBtn = queryMultiple([
        '[data-e2e="browse-follow-button"]',
        '[data-e2e="video-follow-button"]',
        'button[class*="FollowButton"]',
        '[data-e2e="follow-button"]',
      ]);

      // Fallback: look for a button with "Follow" text that is not "Following"
      if (!followBtn) {
        const container = getVideoContainer();
        const searchRoot = container || document;
        const buttons = searchRoot.querySelectorAll('button, [role="button"]');
        for (const btn of buttons) {
          const text = (btn.textContent || "").trim();
          if (/^Follow$/i.test(text) && !btn.disabled) {
            followBtn = btn;
            break;
          }
        }
      }

      if (!followBtn) {
        log("Follow button not found or already following, skipping.");
        return false;
      }

      // Check if already following (button text or state)
      const btnText = (followBtn.textContent || "").trim().toLowerCase();
      if (btnText === "following" || btnText === "friends" || btnText === "requested") {
        log("Already following this creator, skipping.");
        return false;
      }

      await randomSleep(500, 1000);
      followBtn.click();
      log("Followed creator.");
      followsThisSession++;

      await randomSleep(500, 1000);
      return true;
    } catch (err) {
      warn("Follow error:", err.message);
      return false;
    }
  }

  // ── Engagement Logic ──

  function getLikeChance() {
    switch (sessionSettings.intensity) {
      case "low":
        return 0;
      case "medium":
        return randomFloat(0.30, 0.50);
      case "high":
        return randomFloat(0.40, 0.60);
      default:
        return 0.30;
    }
  }

  function getCommentChance() {
    switch (sessionSettings.intensity) {
      case "low":
        return 0;
      case "medium":
        return 0;
      case "high":
        return randomFloat(0.05, 0.10);
      default:
        return 0;
    }
  }

  function getCopyLinkChance() {
    switch (sessionSettings.intensity) {
      case "low":
        return 0;
      case "medium":
        return randomFloat(0.05, 0.10);
      case "high":
        return randomFloat(0.10, 0.15);
      default:
        return 0;
    }
  }

  function getRepostChance() {
    switch (sessionSettings.intensity) {
      case "low":
        return 0;
      case "medium":
        return 0;
      case "high":
        return randomFloat(0.03, 0.05);
      default:
        return 0;
    }
  }

  function getFollowChance() {
    switch (sessionSettings.intensity) {
      case "low":
        return 0;
      case "medium":
        return 0;
      case "high":
        return randomFloat(0.05, 0.08);
      default:
        return 0;
    }
  }

  async function engageWithCurrentVideo() {
    if (!sessionActive) return;

    // Watch the video
    await watchCurrentVideo();
    if (!sessionActive) return;

    const likeChance = getLikeChance();
    const commentChance = getCommentChance();

    // Decide whether to like
    let didLike = false;
    if (likeChance > 0 && shouldDo(likeChance)) {
      // Avoid liking too many consecutive videos
      if (lastVideoLiked && consecutiveLikes >= 2) {
        log("Skipping like to avoid consecutive pattern");
      } else {
        didLike = await likeCurrentVideo();
      }
    }

    if (didLike) {
      consecutiveLikes++;
      lastVideoLiked = true;
    } else {
      consecutiveLikes = 0;
      lastVideoLiked = false;
    }

    // Decide whether to comment
    if (commentChance > 0 && shouldDo(commentChance)) {
      await commentOnCurrentVideo();
    }

    if (!sessionActive) return;

    // Decide on at most one extra action: copy link, repost, or follow
    const copyLinkChance = getCopyLinkChance();
    const repostChance = getRepostChance();
    const followChance = getFollowChance();

    const roll = Math.random();
    let extraDone = false;

    if (!extraDone && followChance > 0 && roll < followChance) {
      try {
        const followed = await followCreator();
        if (followed) {
          videosFollowed++;
          sendUpdate("follow");
          log(`Total follows: ${videosFollowed}`);
          extraDone = true;
        }
      } catch (err) {
        warn("Follow action error:", err.message);
      }
    }

    if (!extraDone && repostChance > 0 && roll < (followChance + repostChance)) {
      try {
        const reposted = await repostVideo();
        if (reposted) {
          videosReposted++;
          sendUpdate("reshare");
          log(`Total reposts: ${videosReposted}`);
          extraDone = true;
        }
      } catch (err) {
        warn("Repost action error:", err.message);
      }
    }

    if (!extraDone && copyLinkChance > 0 && roll < (followChance + repostChance + copyLinkChance)) {
      try {
        const copied = await copyLinkOnVideo();
        if (copied) {
          videosCopied++;
          sendUpdate("copy_link");
          log(`Total copy links: ${videosCopied}`);
        }
      } catch (err) {
        warn("Copy link action error:", err.message);
      }
    }
  }

  // ── Break Logic ──

  function shouldTakeBreak() {
    // Every 3-5 minutes, take a break
    const elapsed = getSessionElapsedMs();
    const breakInterval = randomBetween(3, 5) * 60 * 1000;
    // Use modulo-ish check: if we're near a break boundary
    const intervalsPassed = Math.floor(elapsed / breakInterval);
    // Simple approach: take a break roughly every 3-5 min based on video count
    return videosWatched > 0 && videosWatched % randomBetween(8, 15) === 0;
  }

  async function takeBreak() {
    if (!sessionActive) return;

    const breakDuration = randomBetween(30, 90) * 1000;
    log(`Taking a break for ${Math.round(breakDuration / 1000)}s...`);

    // 5% chance: visit a creator's profile during the break
    if (shouldDo(0.05)) {
      await visitCreatorProfile();
    }

    // Idle for the remaining break time
    const remaining = Math.max(breakDuration - 15000, 10000);
    await sleep(remaining);

    log("Break over, resuming...");
  }

  // ── Main Loop ──

  async function runEngagementLoop() {
    log("Engagement loop starting...");

    // Navigate to FYP if not already there
    if (!window.location.pathname.startsWith("/foryou")) {
      log("Not on FYP, navigating...");
      window.location.href = "https://www.tiktok.com/foryou";
      // Page will reload and content script re-injects
      return;
    }

    // Wait for page to settle
    await randomSleep(2000, 5000);

    // Check login status
    await randomSleep(1000, 2000);
    if (!checkLoggedIn()) {
      warn("User does not appear to be logged in to TikTok");
      // Continue anyway — watching still works, but likes/comments may fail
    }

    // Start progress reporting (every 30 seconds)
    progressTimer = setInterval(() => {
      if (sessionActive) {
        sendProgress();
      }
    }, 30000);

    // Main engagement loop
    while (sessionActive && !isSessionExpired()) {
      try {
        // Occasionally fast-skip 2-3 videos (simulating human boredom)
        if (shouldDo(0.08)) {
          const skips = randomBetween(2, 3);
          log(`Fast-skipping ${skips} videos...`);
          for (let i = 0; i < skips; i++) {
            if (!sessionActive || isSessionExpired()) break;
            await scrollToNextVideo();
            // Brief pause between skips
            await randomSleep(800, 2000);
            videosWatched++;
            sendUpdate("watch");
          }
          continue;
        }

        // Engage with current video
        await engageWithCurrentVideo();
        if (!sessionActive || isSessionExpired()) break;

        // Check if we need a break
        if (shouldTakeBreak()) {
          await takeBreak();
          if (!sessionActive || isSessionExpired()) break;
        }

        // Scroll to next video
        await scrollToNextVideo();

        // Variable delay before engaging with next video
        await randomSleep(1000, 3000);
      } catch (err) {
        warn("Error in engagement loop:", err.message);
        await randomSleep(3000, 5000);
      }
    }

    // Session complete
    log("Engagement loop finished");
    cleanup();

    try {
      chrome.runtime.sendMessage({
        type: "ENGAGEMENT_COMPLETE",
        watched: videosWatched,
        liked: videosLiked,
        commented: videosCommented,
        copied: videosCopied,
        reposted: videosReposted,
        followed: videosFollowed,
        duration: Math.floor(getSessionElapsedMs() / 1000),
      });
    } catch (err) {
      warn("Failed to send completion message:", err.message);
    }
  }

  // ── Lifecycle ──

  function cleanup() {
    sessionActive = false;
    if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
    if (breakTimer) {
      clearTimeout(breakTimer);
      breakTimer = null;
    }
  }

  function resetState() {
    cleanup();
    videosWatched = 0;
    videosLiked = 0;
    videosCommented = 0;
    videosCopied = 0;
    videosReposted = 0;
    videosFollowed = 0;
    followsThisSession = 0;
    usedComments = new Set();
    lastVideoLiked = false;
    consecutiveLikes = 0;
    sessionStartTime = 0;
    sessionSettings = { duration: 10, intensity: "medium" };
  }

  // ── Message Listener ──

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === "START_ENGAGEMENT") {
      log("TikTok engagement starting...", message);

      if (sessionActive) {
        log("Session already active, ignoring duplicate start");
        sendResponse({ status: "already_active" });
        return true;
      }

      resetState();

      sessionSettings = {
        duration: message.duration || 10,
        intensity: message.intensity || "medium",
      };
      sessionStartTime = Date.now();
      sessionActive = true;

      sendResponse({ status: "started" });

      // Run async engagement loop (don't block the message handler)
      runEngagementLoop().catch((err) => {
        warn("Engagement loop crashed:", err.message);
        cleanup();
      });

      return true;
    }

    if (message.type === "STOP_ENGAGEMENT") {
      log("TikTok engagement stopping...");
      cleanup();
      sendResponse({
        status: "stopped",
        watched: videosWatched,
        liked: videosLiked,
        commented: videosCommented,
        copied: videosCopied,
        reposted: videosReposted,
        followed: videosFollowed,
      });
      return true;
    }

    return false;
  });

  log("TikTok content script loaded.");
})();
