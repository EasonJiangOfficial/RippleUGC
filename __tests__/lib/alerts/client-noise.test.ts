import { describe, expect, it } from "vitest";
import {
  isChunkLoadError,
  isClientNoise,
  normalizeErrorSignature,
  normalizeRoute,
} from "@/lib/alerts/client-noise";

describe("isClientNoise", () => {
  it("flags ResizeObserver loop warnings", () => {
    expect(
      isClientNoise("Error", "ResizeObserver loop limit exceeded"),
    ).toBe(true);
  });

  it("flags browser-extension stack frames", () => {
    expect(
      isClientNoise("TypeError", "boom", "at f (chrome-extension://abc/x.js:1:1)"),
    ).toBe(true);
  });

  it("flags cross-origin opaque 'Script error.'", () => {
    expect(isClientNoise("Error", "Script error.")).toBe(true);
  });

  it("flags AbortError / navigation aborts", () => {
    expect(isClientNoise("AbortError", "The operation was aborted")).toBe(true);
  });

  it("does NOT flag a real app TypeError", () => {
    expect(
      isClientNoise("TypeError", "Cannot read properties of undefined (reading 'id')"),
    ).toBe(false);
  });

  /**
   * Host-injected script noise — see INJECTED_HOST_SCRIPT_NOISE in
   * lib/alerts/client-noise.ts. Both payloads below are verbatim from
   * production SystemAlert rows (client/runtime CLIENT_UNHANDLED_ERROR,
   * 19 occurrences combined). Neither identifier exists anywhere in this
   * repo — they are thrown by scripts the in-app browser / WebKit itself
   * injects into our document, so there is no code of ours to fix.
   */
  it("flags the iOS/WKWebView native-bridge throw (Safari phrasing)", () => {
    expect(
      isClientNoise(
        "TypeError",
        "undefined is not an object (evaluating 'window.webkit.messageHandlers')",
        "sendDataToNative@https://www.rippleugc.com/:1:1142\nsendPageHideMessage@https://www.rippleugc.com/:1:3712",
      ),
    ).toBe(true);
  });

  it("flags the same native-bridge throw in Chromium phrasing (stack match)", () => {
    // Chromium words the throw differently, so the message substring misses —
    // the injected function name in the stack is what catches it.
    expect(
      isClientNoise(
        "TypeError",
        "Cannot read properties of undefined (reading 'messageHandlers')",
        "at sendDataToNative (https://www.rippleugc.com/:1:1142)\n    at sendPageHideMessage (https://www.rippleugc.com/:1:3712)",
      ),
    ).toBe(true);
  });

  it("flags WebKit's own modern-media-controls EmptyRanges throw", () => {
    expect(
      isClientNoise(
        "ReferenceError",
        "Can't find variable: EmptyRanges",
        "played@\nsyncControl@\nhandleEvent@",
      ),
    ).toBe(true);
  });

  it("does NOT flag one of OUR errors that merely mentions webkit", () => {
    // The filter matches the injected identifier, not the vendor word — a real
    // bug in our own webkit-prefixed CSS/AudioContext code must still report.
    expect(
      isClientNoise(
        "TypeError",
        "w.webkitAudioContext is not a constructor",
        "at NotificationInbox (https://www.rippleugc.com/_next/static/chunks/abc.js:1:1)",
      ),
    ).toBe(false);
  });

  it("flags the un-actionable WebGL context-creation failure (device/GPU noise)", () => {
    // three.js WebGLRenderer's exact throw when a device can't grant a context —
    // surfaces as an async rejection from the landing Brain3D; page still works.
    expect(isClientNoise("Error", "Error creating WebGL context.")).toBe(true);
  });

  it("matches the WebGL noise case-insensitively and inside a longer message", () => {
    expect(
      isClientNoise("Error", "THREE.WebGLRenderer: Error creating WebGL context."),
    ).toBe(true);
  });

  it("does NOT over-match a DIFFERENT, actionable WebGL error", () => {
    // Only the specific "error creating webgl context" string is noise; a real
    // context-loss bug must still be captured, not silently dropped.
    expect(isClientNoise("Error", "WebGL context lost while rendering the chart")).toBe(
      false,
    );
  });
});

describe("isChunkLoadError", () => {
  it("detects webpack ChunkLoadError", () => {
    expect(isChunkLoadError("ChunkLoadError", "Loading chunk 42 failed.")).toBe(true);
  });
  it("detects dynamic import failures", () => {
    expect(
      isChunkLoadError("TypeError", "Failed to fetch dynamically imported module: /x.js"),
    ).toBe(true);
  });
  it("ignores unrelated errors", () => {
    expect(isChunkLoadError("TypeError", "x is not a function")).toBe(false);
  });
});

describe("normalizeRoute", () => {
  it("strips query strings and hashes", () => {
    expect(normalizeRoute("/posts/abc?tab=stats#top")).toBe("/posts/abc");
  });

  it("collapses UUID + numeric + long-id segments to :id", () => {
    expect(
      normalizeRoute("/campaigns/9f1c8b2a-1234-4abc-9def-0123456789ab/edit"),
    ).toBe("/campaigns/:id/edit");
    expect(normalizeRoute("/users/12345")).toBe("/users/:id");
    expect(normalizeRoute("/posts/clab1234567890xyz")).toBe("/posts/:id");
  });

  it("keeps short human-readable segments", () => {
    expect(normalizeRoute("/dashboard/settings")).toBe("/dashboard/settings");
  });

  it("reduces a full URL to its path", () => {
    expect(normalizeRoute("https://rippleugc.com/posts/abc?x=1")).toBe("/posts/abc");
  });
});

describe("normalizeErrorSignature", () => {
  it("collapses per-request numbers, ids, and URLs so the same crash dedups", () => {
    const a = normalizeErrorSignature(
      "Failed to load https://cdn.example.com/v/9f1c8b2a-1234-4abc-9def-0123456789ab.mp4 (status 503)",
    );
    const b = normalizeErrorSignature(
      "Failed to load https://cdn.example.com/v/00000000-0000-0000-0000-000000000000.mp4 (status 404)",
    );
    expect(a).toBe(b);
  });

  it("keeps distinct messages distinct", () => {
    expect(normalizeErrorSignature("x is not a function")).not.toBe(
      normalizeErrorSignature("y is undefined"),
    );
  });
});
