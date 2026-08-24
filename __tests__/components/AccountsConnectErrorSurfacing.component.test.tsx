// @vitest-environment jsdom
/**
 * Connect FAILURES must reach the creator. Both transports.
 *
 * HISTORICAL — the Outstand OAuth callback was DELETED with the rest of the
 * provider in PR #1509; there is no `app/api/oauth/outstand/*` route to open.
 * It wrote a real sentence onto its failure redirect as
 * `?error=<code>&message=<sentence>`. Nothing read it:
 *
 *   - FULL-PAGE (mobile, popup blocked, in-app webview): the mount effect's
 *     if/else chain ended at `post_for_me_failed` with NO `else`, so an
 *     Outstand code produced no toast at all — and the `replaceState` right
 *     after then stripped the message from the URL, destroying the evidence
 *     too. A creator tapped Reconnect, hit Cancel on TikTok, and landed on a
 *     byte-identical page. So they tapped again.
 *   - POPUP: `reasonText[reason] ?? reason` printed the raw slug, so the
 *     creator literally read "TikTok connection failed: outstand_failed".
 *
 * These tests fail on the old code and pass on the fix.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, act } from "@testing-library/react";

vi.mock("@/lib/oauth-popup", () => ({
  openOAuthPopup: () => null,
  startOAuthFlow: () => ({ mode: "redirect" as const }),
  launchOAuthWithPopupFallback: () => ({ mode: "redirect" as const }),
  isPopupDefinitelyOpen: () => false,
}));

let searchParamsString = "";
let cachedInput: string | null = null;
let cached: URLSearchParams | null = null;
vi.mock("next/navigation", () => ({
  useSearchParams: () => {
    if (cached === null || cachedInput !== searchParamsString) {
      cachedInput = searchParamsString;
      cached = new URLSearchParams(searchParamsString);
    }
    return cached;
  },
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: toastSuccess,
    error: toastError,
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  const Stub = ReactMod.forwardRef(
    ({ children }: Record<string, unknown>, ref: unknown) =>
      ReactMod.createElement("div", { ref }, children as React.ReactNode),
  );
  return {
    motion: new Proxy({}, { get: () => Stub }),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

import { AccountsContent } from "@/components/accounts/AccountsContent";

/** The sentence the real callback writes for a cancelled Outstand connect. */
const WRITTEN =
  "You cancelled the connection, so nothing was changed. You can try again.";

function installFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      const body = url.includes("/api/user/plan") ? { isPro: true } : [];
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(body),
        text: () => Promise.resolve(JSON.stringify(body)),
      } as unknown as Response);
    }),
  );
}

/** Every toast.error argument, joined — order-independent matching. */
const errorText = () => toastError.mock.calls.map((c) => String(c[0])).join(" | ");

beforeEach(() => {
  vi.clearAllMocks();
  searchParamsString = "";
  cachedInput = null;
  cached = null;
  installFetch();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  window.history.replaceState({}, "", "/posts/create?accounts=1");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("full-page connect failure", () => {
  it("renders the message the callback wrote", async () => {
    searchParamsString = `error=outstand_failed&message=${encodeURIComponent(WRITTEN)}`;
    render(<AccountsContent />);
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(errorText()).toContain(WRITTEN);
  });

  it("says something legible for an error code it has never seen and no message", async () => {
    searchParamsString = "error=outstand_state_invalid";
    render(<AccountsContent />);
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    const text = errorText();
    // Not silence, and not the raw slug.
    expect(text).not.toContain("outstand_state_invalid");
    expect(text.length).toBeGreaterThan(20);
  });

  it("still shows nothing when there is no error at all", async () => {
    searchParamsString = "";
    render(<AccountsContent />);
    await waitFor(() => expect(document.body).toBeTruthy());
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("popup connect failure", () => {
  async function postCompletion(payload: Record<string, unknown>) {
    render(<AccountsContent />);
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "oauth_complete", ...payload },
          origin: window.location.origin,
        }),
      );
    });
  }

  it("renders the written sentence, never the raw token", async () => {
    await postCompletion({
      platform: "tiktok",
      success: false,
      errorReason: "outstand_failed",
      message: WRITTEN,
    });
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    const text = errorText();
    expect(text).toContain(WRITTEN);
    expect(text).not.toContain("outstand_failed");
  });

  it("never prints a bare slug when the callback sent no message", async () => {
    await postCompletion({
      platform: "tiktok",
      success: false,
      errorReason: "outstand_unavailable",
    });
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(errorText()).not.toContain("outstand_unavailable");
  });
});
