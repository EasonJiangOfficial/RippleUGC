// ── RippleUGC — Instagram Reels Engagement Content Script ──

(function () {
  "use strict";

  // ── Constants ──

  const LOG_PREFIX = "[RippleUGC]";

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

  const INTENSITY_CONFIG = {
    low: { likeChance: 0, commentChance: 0, copyLinkChance: 0, repostChance: 0, followChance: 0 },
    medium: { likeChance: [0.3, 0.5], commentChance: 0, copyLinkChance: [0.05, 0.1], repostChance: 0, followChance: 0 },
    high: { likeChance: [0.4, 0.6], commentChance: [0.05, 0.1], copyLinkChance: [0.1, 0.15], repostChance: [0.03, 0.05], followChance: [0.05, 0.08] },
  };

  // ── State ──

  let running = false;
  let stopRequested = false;
  let sessionStartTime = 0;
  let durationMs = 0;
  let intensity = "medium";
  let stats = { watched: 0, liked: 0, commented: 0, copied: 0, reposted: 0, followed: 0 };
  let followsThisSession = 0;
  const MAX_FOLLOWS_PER_SESSION = 3;
  let usedComments = new Set();
  let reelsSinceLike = 0;
  let progressIntervalId = null;

  // ── Utility Functions ──

  /**
   * @param {number} min
   * @param {number} max
   * @returns {number}
   */
  function randInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  /**
   * @param {number} min
   * @param {number} max
   * @returns {number}
   */
  function randFloat(min, max) {
    return Math.random() * (max - min) + min;
  }

  /**
   * @param {number} ms
   * @returns {Promise<void>}
   */
  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * @param {number} minMs
   * @param {number} maxMs
   * @returns {Promise<void>}
   */
  function randomDelay(minMs, maxMs) {
    return sleep(randInt(minMs, maxMs));
  }

  /**
   * @param {number} probability 0-1
   * @returns {boolean}
   */
  function chance(probability) {
    return Math.random() < probability;
  }

  /**
   * Return a probability within a [min, max] range (randomized per decision).
   * @param {[number, number] | number} range
   * @returns {number}
   */
  function resolveChance(range) {
    if (typeof range === "number") return range;
    return randFloat(range[0], range[1]);
  }

  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  function warn(...args) {
    console.warn(LOG_PREFIX, ...args);
  }

  // ── Notification to background ──

  function reportAction(action) {
    try {
      chrome.runtime.sendMessage({ type: "ENGAGEMENT_UPDATE", action });
    } catch (err) {
      warn("Failed to report action:", err.message);
    }
  }

  function reportProgress() {
    const elapsed = Math.floor((Date.now() - sessionStartTime) / 1000);
    try {
      chrome.runtime.sendMessage({
        type: "ENGAGEMENT_PROGRESS",
        data: {
          watched: stats.watched,
          liked: stats.liked,
          commented: stats.commented,
          copied: stats.copied,
          reposted: stats.reposted,
          followed: stats.followed,
          elapsed,
        },
      });
    } catch (err) {
      warn("Failed to report progress:", err.message);
    }
  }

  function reportComplete() {
    const totalSeconds = Math.floor((Date.now() - sessionStartTime) / 1000);
    try {
      chrome.runtime.sendMessage({
        type: "ENGAGEMENT_COMPLETE",
        data: {
          watched: stats.watched,
          liked: stats.liked,
          commented: stats.commented,
          copied: stats.copied,
          reposted: stats.reposted,
          followed: stats.followed,
          duration: totalSeconds,
        },
      });
    } catch (err) {
      warn("Failed to report completion:", err.message);
    }
  }

  // ── Login Detection ──

  function isLoggedIn() {
    try {
      // Instagram shows a "Log in" link/button when not logged in.
      // Check multiple signals.
      const loginLinks = document.querySelectorAll('a[href="/accounts/login/"]');
      if (loginLinks.length > 0) return false;

      // Check for login button text
      const buttons = document.querySelectorAll("button");
      for (const btn of buttons) {
        const text = (btn.textContent || "").trim().toLowerCase();
        if (text === "log in" || text === "sign up") return false;
      }

      // If we see a navigation bar with profile-related links, we are likely logged in
      const navLinks = document.querySelectorAll('a[href*="/direct/"]');
      if (navLinks.length > 0) return true;

      // Fallback: assume logged in if no login prompts detected
      return true;
    } catch {
      return true; // Don't block on detection errors
    }
  }

  // ── DOM Helpers (resilient to class name changes) ──

  /**
   * Find the currently visible/active video element on a Reels page.
   * Instagram renders multiple <video> elements; the active one is
   * the one nearest the viewport center.
   * @returns {HTMLVideoElement | null}
   */
  function findActiveVideo() {
    try {
      const videos = document.querySelectorAll("video");
      if (videos.length === 0) return null;
      if (videos.length === 1) return videos[0];

      const viewportCenter = window.innerHeight / 2;
      let closest = null;
      let closestDist = Infinity;

      for (const video of videos) {
        const rect = video.getBoundingClientRect();
        const center = rect.top + rect.height / 2;
        const dist = Math.abs(center - viewportCenter);
        if (dist < closestDist) {
          closestDist = dist;
          closest = video;
        }
      }
      return closest;
    } catch {
      return null;
    }
  }

  /**
   * Find the reel container that holds the active video.
   * Walk up from the video element to find a suitable parent.
   * @param {HTMLVideoElement} video
   * @returns {HTMLElement | null}
   */
  function findReelContainer(video) {
    try {
      let el = video;
      // Walk up to find a container with like/comment buttons
      for (let i = 0; i < 10; i++) {
        el = el.parentElement;
        if (!el) return null;
        // Look for a container that has SVG buttons (like, comment, share)
        const svgs = el.querySelectorAll("svg");
        if (svgs.length >= 3) return el;
      }
      return video.parentElement?.parentElement?.parentElement || null;
    } catch {
      return null;
    }
  }

  /**
   * Find the like button within a reel container.
   * Strategies (ordered by reliability):
   * 1. aria-label containing "Like" (not "Unlike")
   * 2. SVG with a heart path
   * @param {HTMLElement} container
   * @returns {{ button: HTMLElement, isLiked: boolean } | null}
   */
  function findLikeButton(container) {
    try {
      // Strategy 1: aria-label
      const allButtons = container.querySelectorAll(
        'button, [role="button"], span[role="button"]'
      );
      for (const btn of allButtons) {
        const label = (btn.getAttribute("aria-label") || "").toLowerCase();
        if (label === "unlike") {
          return { button: btn, isLiked: true };
        }
        if (label === "like") {
          return { button: btn, isLiked: false };
        }
      }

      // Strategy 2: Look for SVG heart shapes
      const svgs = container.querySelectorAll("svg");
      for (const svg of svgs) {
        const ariaLabel = (svg.getAttribute("aria-label") || "").toLowerCase();
        if (ariaLabel === "like" || ariaLabel === "unlike") {
          const btn = svg.closest("button") || svg.closest('[role="button"]') || svg.parentElement;
          return {
            button: btn,
            isLiked: ariaLabel === "unlike",
          };
        }
      }

      return null;
    } catch {
      return null;
    }
  }

  /**
   * Find the comment input area.
   * @param {HTMLElement} container
   * @returns {HTMLElement | null}
   */
  function findCommentInput(container) {
    try {
      // Strategy 1: textarea or contenteditable for comments
      const textarea = container.querySelector(
        'textarea[aria-label], textarea[placeholder]'
      );
      if (textarea) return textarea;

      // Strategy 2: contenteditable div used as comment box
      const editables = container.querySelectorAll('[contenteditable="true"]');
      for (const el of editables) {
        const placeholder =
          el.getAttribute("aria-label") || el.getAttribute("data-placeholder") || "";
        if (/comment/i.test(placeholder) || /add a comment/i.test(placeholder)) {
          return el;
        }
      }

      // Strategy 3: Look for comment icon button to open comment box, then find textarea
      const commentBtns = container.querySelectorAll('button, [role="button"]');
      for (const btn of commentBtns) {
        const label = (btn.getAttribute("aria-label") || "").toLowerCase();
        if (label === "comment" || label === "comments") {
          return btn; // Return the button itself — caller will click to open
        }
      }

      // Strategy 4: search broader (whole document) for the comment textarea
      const globalTextarea = document.querySelector(
        'textarea[aria-label*="comment" i], textarea[placeholder*="comment" i]'
      );
      if (globalTextarea) return globalTextarea;

      return null;
    } catch {
      return null;
    }
  }

  /**
   * Find the post/submit button for comments.
   * @returns {HTMLElement | null}
   */
  function findPostButton() {
    try {
      // Look for a "Post" button near the comment area
      const buttons = document.querySelectorAll(
        'button, [role="button"], div[role="button"]'
      );
      for (const btn of buttons) {
        const text = (btn.textContent || "").trim().toLowerCase();
        if (text === "post") {
          // Make sure it's a submit button, not something else
          if (!btn.disabled) return btn;
        }
      }

      // Also check for submit buttons by type
      const submitBtns = document.querySelectorAll('button[type="submit"]');
      for (const btn of submitBtns) {
        const text = (btn.textContent || "").trim().toLowerCase();
        if (text === "post" || text === "reply") return btn;
      }

      return null;
    } catch {
      return null;
    }
  }

  // ── Actions ──

  /**
   * Get video duration in seconds. Falls back to a default.
   * @param {HTMLVideoElement} video
   * @returns {number}
   */
  function getVideoDuration(video) {
    try {
      if (video.duration && isFinite(video.duration) && video.duration > 0) {
        return video.duration;
      }
    } catch {
      // ignore
    }
    return 15; // Default assumption for short reels
  }

  /**
   * Watch the current reel fully (with human-like variations).
   * @param {HTMLVideoElement} video
   * @returns {Promise<void>}
   */
  async function watchCurrentReel(video) {
    const duration = getVideoDuration(video);

    // 10% chance: only partial watch (3-8 seconds)
    if (chance(0.1)) {
      const partialTime = randInt(3000, 8000);
      log(`Partial watch: ${(partialTime / 1000).toFixed(1)}s of ${duration.toFixed(1)}s`);
      await sleep(partialTime);
      return;
    }

    // Normal: watch the full video
    const watchMs = duration * 1000 + randInt(300, 1500);
    const cappedMs = Math.min(watchMs, 90000);
    log(`Watching reel for ${(cappedMs / 1000).toFixed(1)}s (duration: ${duration.toFixed(1)}s)`);
    await sleep(cappedMs);

    // 5% chance: rewatch (simulate scrolling back and watching again)
    if (chance(0.05)) {
      log("Rewatching reel...");
      try {
        video.currentTime = 0;
        video.play().catch(() => {});
      } catch {
        // ignore
      }
      const rewatchMs = Math.min(duration * 1000, 30000) + randInt(500, 2000);
      await sleep(rewatchMs);
    }
  }

  /**
   * Scroll to the next reel.
   * Uses keyboard arrow down or manual scroll.
   * @returns {Promise<void>}
   */
  async function scrollToNextReel() {
    try {
      // Random choice between methods
      const method = Math.random();

      if (method < 0.5) {
        // Method 1: Keyboard arrow down
        document.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowDown",
            code: "ArrowDown",
            keyCode: 40,
            which: 40,
            bubbles: true,
          })
        );
      } else {
        // Method 2: Smooth scroll by viewport height with some variance
        const scrollAmount = window.innerHeight + randInt(-50, 50);
        window.scrollBy({
          top: scrollAmount,
          behavior: "smooth",
        });
      }

      // Wait for the scroll to settle and new content to load
      await randomDelay(800, 2000);
    } catch (err) {
      warn("Scroll error:", err.message);
      // Fallback: basic scroll
      window.scrollBy(0, window.innerHeight);
      await sleep(1000);
    }
  }

  /**
   * Like the current reel via double-tap or button click.
   * @param {HTMLVideoElement} video
   * @param {HTMLElement} container
   * @returns {Promise<boolean>} true if liked
   */
  async function likeReel(video, container) {
    try {
      const likeInfo = findLikeButton(container);
      if (!likeInfo) {
        log("Like button not found, skipping like.");
        return false;
      }
      if (likeInfo.isLiked) {
        log("Already liked, skipping.");
        return false;
      }

      // Random delay before liking (0.3-1s)
      await randomDelay(300, 1000);

      const method = Math.random();

      if (method < 0.4) {
        // Method 1: Double-tap the video
        log("Liking via double-tap.");
        const rect = video.getBoundingClientRect();
        const x = rect.left + rect.width / 2 + randInt(-30, 30);
        const y = rect.top + rect.height / 2 + randInt(-30, 30);

        for (let i = 0; i < 2; i++) {
          video.dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              clientX: x,
              clientY: y,
            })
          );
          await sleep(randInt(50, 120));
        }
      } else {
        // Method 2: Click the like button
        log("Liking via button click.");
        likeInfo.button.click();
      }

      await randomDelay(200, 500);

      // Verify like happened
      const afterLike = findLikeButton(container);
      if (afterLike && afterLike.isLiked) {
        log("Like confirmed.");
        return true;
      }

      // Even if we can't confirm, assume it worked if no error
      return true;
    } catch (err) {
      warn("Like error:", err.message);
      return false;
    }
  }

  /**
   * Type text character by character with random delays.
   * @param {HTMLElement} inputEl
   * @param {string} text
   * @returns {Promise<void>}
   */
  async function typeText(inputEl, text) {
    inputEl.focus();
    await sleep(200);

    for (const char of text) {
      if (stopRequested) return;

      // For textarea elements
      if (inputEl.tagName === "TEXTAREA" || inputEl.tagName === "INPUT") {
        inputEl.value += char;
        inputEl.dispatchEvent(new Event("input", { bubbles: true }));
      } else {
        // For contenteditable elements
        inputEl.textContent += char;
        inputEl.dispatchEvent(new Event("input", { bubbles: true }));
      }

      // Also dispatch keydown/keyup for React's synthetic event system
      inputEl.dispatchEvent(
        new KeyboardEvent("keydown", { key: char, bubbles: true })
      );
      inputEl.dispatchEvent(
        new KeyboardEvent("keyup", { key: char, bubbles: true })
      );

      await sleep(randInt(50, 150));
    }
  }

  /**
   * Pick a comment from the pool that hasn't been used this session.
   * @returns {string | null}
   */
  function pickComment() {
    const available = COMMENT_POOL.filter((c) => !usedComments.has(c));
    if (available.length === 0) return null;
    const picked = available[randInt(0, available.length - 1)];
    usedComments.add(picked);
    return picked;
  }

  /**
   * Comment on the current reel.
   * @param {HTMLElement} container
   * @returns {Promise<boolean>} true if commented
   */
  async function commentOnReel(container) {
    try {
      const comment = pickComment();
      if (!comment) {
        log("No more unused comments available.");
        return false;
      }

      // Random delay before commenting (1-3s)
      await randomDelay(1000, 3000);

      let inputEl = findCommentInput(container);
      if (!inputEl) {
        log("Comment input not found, skipping.");
        return false;
      }

      // If we found a comment button (not an input), click it to open the input
      if (
        inputEl.tagName === "BUTTON" ||
        inputEl.getAttribute("role") === "button"
      ) {
        log("Clicking comment button to open input...");
        inputEl.click();
        await randomDelay(500, 1000);

        // Now look for the actual input
        inputEl = findCommentInput(container);
        if (
          !inputEl ||
          inputEl.tagName === "BUTTON" ||
          inputEl.getAttribute("role") === "button"
        ) {
          // Try broader search
          inputEl =
            document.querySelector('textarea[aria-label*="comment" i]') ||
            document.querySelector('textarea[placeholder*="comment" i]') ||
            document.querySelector('[contenteditable="true"]');
        }
        if (!inputEl) {
          log("Comment input still not found after clicking button.");
          return false;
        }
      }

      log(`Typing comment: "${comment}"`);
      await typeText(inputEl, comment);

      await randomDelay(500, 1000);

      // Find and click Post button
      const postBtn = findPostButton();
      if (postBtn) {
        postBtn.click();
        log("Comment posted.");
        await randomDelay(1000, 2000);
        return true;
      }

      // Fallback: try pressing Enter
      inputEl.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          bubbles: true,
        })
      );
      log("Comment submitted via Enter key.");
      await randomDelay(1000, 2000);
      return true;
    } catch (err) {
      warn("Comment error:", err.message);
      return false;
    }
  }

  /**
   * Copy the link of the current reel via the share menu.
   * @param {HTMLElement} container
   * @returns {Promise<boolean>}
   */
  async function copyLinkOnReel(container) {
    try {
      // Find the share button (paper plane / share icon)
      const allButtons = container.querySelectorAll(
        'button, [role="button"], span[role="button"]'
      );
      let shareBtn = null;
      for (const btn of allButtons) {
        const label = (btn.getAttribute("aria-label") || "").toLowerCase();
        if (label.includes("share")) {
          shareBtn = btn;
          break;
        }
      }

      // Fallback: look for SVG with share aria-label
      if (!shareBtn) {
        const svgs = container.querySelectorAll("svg");
        for (const svg of svgs) {
          const ariaLabel = (svg.getAttribute("aria-label") || "").toLowerCase();
          if (ariaLabel.includes("share") || ariaLabel.includes("send")) {
            shareBtn = svg.closest("button") || svg.closest('[role="button"]') || svg.parentElement;
            break;
          }
        }
      }

      if (!shareBtn) {
        log("Share button not found, skipping copy link.");
        return false;
      }

      await randomDelay(300, 800);
      shareBtn.click();
      log("Clicked share button for copy link.");

      // Wait for share menu to appear
      await randomDelay(500, 1000);

      // Find "Copy Link" option in the share menu
      const menuButtons = document.querySelectorAll(
        'button, [role="button"], [role="menuitem"], div[role="dialog"] button'
      );
      let copyBtn = null;
      for (const btn of menuButtons) {
        const text = (btn.textContent || "").trim().toLowerCase();
        if (text.includes("copy link") || text.includes("copy")) {
          copyBtn = btn;
          break;
        }
      }

      if (!copyBtn) {
        log("Copy Link option not found in share menu.");
        // Try to close the share menu
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await sleep(300);
        return false;
      }

      copyBtn.click();
      log("Copied link.");
      await randomDelay(300, 500);

      // Close share menu if still open
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await sleep(300);

      return true;
    } catch (err) {
      warn("Copy link error:", err.message);
      // Try to close any open menu
      try {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      } catch { /* ignore */ }
      return false;
    }
  }

  /**
   * Repost/reshare the current reel.
   * @param {HTMLElement} container
   * @returns {Promise<boolean>}
   */
  async function repostReel(container) {
    try {
      // Find the share button first
      const allButtons = container.querySelectorAll(
        'button, [role="button"], span[role="button"]'
      );
      let shareBtn = null;
      for (const btn of allButtons) {
        const label = (btn.getAttribute("aria-label") || "").toLowerCase();
        if (label.includes("share")) {
          shareBtn = btn;
          break;
        }
      }

      if (!shareBtn) {
        const svgs = container.querySelectorAll("svg");
        for (const svg of svgs) {
          const ariaLabel = (svg.getAttribute("aria-label") || "").toLowerCase();
          if (ariaLabel.includes("share") || ariaLabel.includes("send")) {
            shareBtn = svg.closest("button") || svg.closest('[role="button"]') || svg.parentElement;
            break;
          }
        }
      }

      if (!shareBtn) {
        log("Share button not found, skipping repost.");
        return false;
      }

      await randomDelay(300, 800);
      shareBtn.click();
      log("Clicked share button for repost.");

      await randomDelay(500, 1000);

      // Look for the repost/reshare option (circular arrow icon or text)
      const menuItems = document.querySelectorAll(
        'button, [role="button"], [role="menuitem"], div[role="dialog"] button'
      );
      let repostBtn = null;
      for (const item of menuItems) {
        const text = (item.textContent || "").trim().toLowerCase();
        const label = (item.getAttribute("aria-label") || "").toLowerCase();
        if (
          text.includes("repost") || text.includes("reshare") ||
          label.includes("repost") || label.includes("reshare")
        ) {
          repostBtn = item;
          break;
        }
      }

      if (!repostBtn) {
        log("Repost option not found in share menu.");
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await sleep(300);
        return false;
      }

      repostBtn.click();
      log("Reposted reel.");
      await randomDelay(300, 500);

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
   * Follow the creator of the current reel.
   * @param {HTMLElement} container
   * @returns {Promise<boolean>}
   */
  async function followCreator(container) {
    try {
      if (followsThisSession >= MAX_FOLLOWS_PER_SESSION) {
        log("Max follows reached for this session, skipping.");
        return false;
      }

      // Find the Follow button near the username
      const allButtons = container.querySelectorAll(
        'button, [role="button"], div[role="button"]'
      );
      let followBtn = null;
      for (const btn of allButtons) {
        const text = (btn.textContent || "").trim().toLowerCase();
        // Only click if it says "Follow", not "Following" or "Requested"
        if (text === "follow") {
          followBtn = btn;
          break;
        }
      }

      // Also check for buttons with specific class patterns
      if (!followBtn) {
        const candidates = container.querySelectorAll('button');
        for (const btn of candidates) {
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

      await randomDelay(500, 1000);
      followBtn.click();
      log("Followed creator.");
      followsThisSession++;

      await randomDelay(500, 1000);
      return true;
    } catch (err) {
      warn("Follow error:", err.message);
      return false;
    }
  }

  /**
   * Visit a random profile from the current reel and browse briefly.
   * @param {HTMLElement} container
   * @returns {Promise<void>}
   */
  async function visitProfile(container) {
    try {
      // Find the username link in the reel
      const profileLinks = container.querySelectorAll('a[href^="/"]');
      const userLink = Array.from(profileLinks).find((a) => {
        const href = a.getAttribute("href") || "";
        // Profile links are like "/username/" (no sub-paths like /p/ or /reel/)
        return /^\/[a-zA-Z0-9._]+\/?$/.test(href);
      });

      if (!userLink) return;

      log("Visiting profile:", userLink.getAttribute("href"));
      userLink.click();
      await randomDelay(3000, 5000);

      // Scroll a bit on their profile
      for (let i = 0; i < randInt(2, 3); i++) {
        window.scrollBy({ top: randInt(200, 400), behavior: "smooth" });
        await randomDelay(1500, 3000);
      }

      // Go back to reels
      log("Returning to reels...");
      window.history.back();
      await randomDelay(2000, 4000);

      // If we didn't land on reels, navigate directly
      if (!window.location.pathname.includes("/reels")) {
        window.location.href = "https://www.instagram.com/reels/";
        await sleep(3000);
      }
    } catch (err) {
      warn("Profile visit error:", err.message);
      // Try to get back to reels
      if (!window.location.pathname.includes("/reels")) {
        window.location.href = "https://www.instagram.com/reels/";
        await sleep(3000);
      }
    }
  }

  /**
   * Take a human-like break (30-90 seconds).
   * @returns {Promise<void>}
   */
  async function takeBreak() {
    const breakDuration = randInt(30000, 90000);
    log(`Taking a break for ${(breakDuration / 1000).toFixed(0)}s...`);
    await sleep(breakDuration);
    log("Break over, resuming.");
  }

  // ── Navigation ──

  /**
   * Navigate to instagram.com/reels/ if not already there.
   * @returns {Promise<boolean>}
   */
  async function ensureOnReelsPage() {
    if (window.location.pathname.includes("/reels")) {
      return true;
    }

    log("Not on reels page, navigating...");
    window.location.href = "https://www.instagram.com/reels/";

    // Wait for navigation
    await sleep(3000);
    return window.location.pathname.includes("/reels");
  }

  // ── Main Engagement Loop ──

  async function runEngagementLoop() {
    log("Engagement loop starting.");

    // Check login
    await sleep(2000); // Let page fully render
    if (!isLoggedIn()) {
      warn("User does not appear to be logged in to Instagram.");
      try {
        chrome.runtime.sendMessage({
          type: "ENGAGEMENT_ERROR",
          error: "Not logged in to Instagram. Please log in first.",
        });
      } catch {
        // ignore
      }
      running = false;
      return;
    }

    // Navigate to reels
    const onReels = await ensureOnReelsPage();
    if (!onReels) {
      warn("Could not navigate to reels page.");
      try {
        chrome.runtime.sendMessage({
          type: "ENGAGEMENT_ERROR",
          error: "Failed to navigate to Instagram Reels.",
        });
      } catch {
        // ignore
      }
      running = false;
      return;
    }

    // Wait for initial content to load
    await randomDelay(2000, 4000);

    const config = INTENSITY_CONFIG[intensity] || INTENSITY_CONFIG.medium;
    let reelsProcessed = 0;
    let lastBreakTime = Date.now();
    const breakIntervalMs = randInt(3 * 60 * 1000, 5 * 60 * 1000);

    while (!stopRequested && Date.now() - sessionStartTime < durationMs) {
      try {
        // Check if it's time for a break
        if (Date.now() - lastBreakTime > breakIntervalMs) {
          await takeBreak();
          lastBreakTime = Date.now();
          if (stopRequested) break;
        }

        // Find the current video
        const video = findActiveVideo();
        if (!video) {
          log("No video found, waiting...");
          await sleep(2000);
          // Try scrolling to trigger loading
          await scrollToNextReel();
          continue;
        }

        const container = findReelContainer(video);

        // Ensure video is playing
        try {
          if (video.paused) {
            video.play().catch(() => {});
          }
        } catch {
          // ignore
        }

        // Watch the reel
        await watchCurrentReel(video);
        if (stopRequested) break;

        reelsProcessed++;
        stats.watched++;
        reportAction("watch");
        log(`Reel #${stats.watched} watched.`);

        // Occasionally do a fast skip through 2-3 reels (15% chance)
        if (chance(0.15)) {
          const skipCount = randInt(2, 3);
          log(`Fast-skipping ${skipCount} reels...`);
          for (let i = 0; i < skipCount; i++) {
            if (stopRequested) break;
            await scrollToNextReel();
            await randomDelay(800, 1500);
            stats.watched++;
            reportAction("watch");
          }
          if (stopRequested) break;
          continue; // Skip interactions for these fast-scrolled reels
        }

        // Decide whether to like
        reelsSinceLike++;
        if (config.likeChance !== 0 && container) {
          const shouldLike =
            reelsSinceLike >= randInt(1, 3) &&
            chance(resolveChance(config.likeChance));

          if (shouldLike) {
            const liked = await likeReel(video, container);
            if (liked) {
              stats.liked++;
              reportAction("like");
              reelsSinceLike = 0;
              log(`Total likes: ${stats.liked}`);
            }
          }
        }

        if (stopRequested) break;

        // Decide whether to comment
        if (config.commentChance !== 0 && container) {
          const shouldComment = chance(resolveChance(config.commentChance));
          if (shouldComment) {
            const commented = await commentOnReel(container);
            if (commented) {
              stats.commented++;
              reportAction("comment");
              log(`Total comments: ${stats.commented}`);
            }
          }
        }

        if (stopRequested) break;

        // Decide on at most one extra action: copy link, repost, or follow
        if (container) {
          const copyLinkChance = config.copyLinkChance !== 0 ? resolveChance(config.copyLinkChance) : 0;
          const repostChance = config.repostChance !== 0 ? resolveChance(config.repostChance) : 0;
          const followChance = config.followChance !== 0 ? resolveChance(config.followChance) : 0;

          // Roll once and pick at most one action
          const roll = Math.random();
          let extraDone = false;

          if (!extraDone && followChance > 0 && roll < followChance) {
            try {
              const followed = await followCreator(container);
              if (followed) {
                stats.followed++;
                reportAction("follow");
                log(`Total follows: ${stats.followed}`);
                extraDone = true;
              }
            } catch (err) {
              warn("Follow action error:", err.message);
            }
          }

          if (!extraDone && repostChance > 0 && roll < (followChance + repostChance)) {
            try {
              const reposted = await repostReel(container);
              if (reposted) {
                stats.reposted++;
                reportAction("reshare");
                log(`Total reposts: ${stats.reposted}`);
                extraDone = true;
              }
            } catch (err) {
              warn("Repost action error:", err.message);
            }
          }

          if (!extraDone && copyLinkChance > 0 && roll < (followChance + repostChance + copyLinkChance)) {
            try {
              const copied = await copyLinkOnReel(container);
              if (copied) {
                stats.copied++;
                reportAction("copy_link");
                log(`Total copy links: ${stats.copied}`);
              }
            } catch (err) {
              warn("Copy link action error:", err.message);
            }
          }
        }

        if (stopRequested) break;

        // Occasionally visit a profile (5% chance)
        if (container && chance(0.05)) {
          await visitProfile(container);
          if (stopRequested) break;
        }

        // Scroll to next reel
        await scrollToNextReel();

        // Variable pause between reels (0.5-2s)
        await randomDelay(500, 2000);
      } catch (err) {
        warn("Error in engagement loop:", err.message);
        // Don't crash — wait and continue
        await sleep(2000);
      }
    }

    // Session complete
    log(
      `Engagement session complete. Watched: ${stats.watched}, Liked: ${stats.liked}, Commented: ${stats.commented}, Copied: ${stats.copied}, Reposted: ${stats.reposted}, Followed: ${stats.followed}`
    );
    reportComplete();
    cleanup();
  }

  // ── Session Management ──

  function cleanup() {
    running = false;
    stopRequested = false;
    if (progressIntervalId) {
      clearInterval(progressIntervalId);
      progressIntervalId = null;
    }
  }

  function startSession(settings) {
    if (running) {
      log("Session already running, ignoring start request.");
      return;
    }

    running = true;
    stopRequested = false;
    sessionStartTime = Date.now();
    durationMs = (settings.duration || 10) * 60 * 1000;
    intensity = settings.intensity || "medium";
    stats = { watched: 0, liked: 0, commented: 0, copied: 0, reposted: 0, followed: 0 };
    usedComments = new Set();
    reelsSinceLike = 0;
    followsThisSession = 0;

    log(
      `Starting session: duration=${settings.duration}min, intensity=${intensity}`
    );

    // Start progress reporting every 30 seconds
    progressIntervalId = setInterval(() => {
      if (running) {
        reportProgress();
      }
    }, 30000);

    // Run the main loop (async, non-blocking)
    runEngagementLoop().catch((err) => {
      warn("Engagement loop crashed:", err.message);
      cleanup();
    });
  }

  function stopSession() {
    if (!running) {
      log("No session running, ignoring stop request.");
      return;
    }

    log("Stop requested, winding down...");
    stopRequested = true;
    // The loop will exit on the next iteration check
  }

  // ── Message Listener ──

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    try {
      if (message.type === "START_ENGAGEMENT") {
        log("Received START_ENGAGEMENT:", message);
        startSession({
          duration: message.duration,
          intensity: message.intensity,
        });
        sendResponse({ status: "started" });
      }

      if (message.type === "STOP_ENGAGEMENT") {
        log("Received STOP_ENGAGEMENT.");
        stopSession();
        sendResponse({ status: "stopped" });
      }
    } catch (err) {
      warn("Message handler error:", err.message);
      sendResponse({ status: "error", error: err.message });
    }

    return true; // Keep channel open for async
  });

  log("Instagram content script loaded.");
})();
