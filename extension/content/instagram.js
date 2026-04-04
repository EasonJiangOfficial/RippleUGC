// Instagram engagement content script
// Full implementation in Phase 2

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "START_ENGAGEMENT") {
    console.log("[RippleUGC] Instagram engagement starting...", message);
    // Phase 2: implement scroll, watch, like, comment
    sendResponse({ status: "started" });
  }
  if (message.type === "STOP_ENGAGEMENT") {
    console.log("[RippleUGC] Instagram engagement stopping...");
    sendResponse({ status: "stopped" });
  }
  return true; // keep channel open for async
});
