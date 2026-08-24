// @vitest-environment jsdom
/**
 * The shared client handler for a refused write during a read-only preview.
 *
 * An org leader called view-as "super inaccurate". Part of that was this: the
 * preview wall answers 403 with `code: "read_only_session"` for EVERY non-GET
 * /api/* request, and exactly one component in the app ever read that code — so
 * everywhere else a deliberate refusal looked like a bug.
 *
 * These pin the three properties that make the one interceptor safe to put in
 * front of every fetch in the app: it speaks up for OUR 403, it stays silent
 * for anyone else's, and it never consumes the body the caller is about to read.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, act } from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";
import { ToastContainer } from "@/components/ui/Toast";
import { ReadOnlyPreviewNotice } from "@/components/ReadOnlyPreviewNotice";
import {
  READ_ONLY_PREVIEW_MESSAGE,
  READ_ONLY_SESSION_CODE,
} from "@/lib/community/mutation-guard";

function mount() {
  return render(
    <ToastProvider>
      <ToastContainer />
      <ReadOnlyPreviewNotice />
    </ToastProvider>,
  );
}

/** A stand-in for whatever the network would have returned. */
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ReadOnlyPreviewNotice", () => {
  it("names the preview when a write is refused by the read-only wall", async () => {
    const base = vi.fn(async () =>
      jsonResponse(403, {
        error: "Read-only session: action blocked while viewing as a member",
        code: READ_ONLY_SESSION_CODE,
      }),
    );
    vi.stubGlobal("fetch", base);
    mount();

    await act(async () => {
      await window.fetch("/api/posts/1", { method: "PATCH" });
    });

    await waitFor(() => {
      expect(screen.getByText(READ_ONLY_PREVIEW_MESSAGE)).toBeTruthy();
    });
  });

  it("leaves the response body intact for the caller", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(403, { code: READ_ONLY_SESSION_CODE })),
    );
    mount();

    let body: unknown;
    await act(async () => {
      const res = await window.fetch("/api/posts/1", { method: "POST" });
      // The interceptor reads a clone(); if it read the real body this throws.
      body = await res.json();
    });
    expect(body).toEqual({ code: READ_ONLY_SESSION_CODE });
  });

  it("stays silent on a 403 that is not the preview wall", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(403, { error: "Upgrade your plan" })),
    );
    mount();

    await act(async () => {
      await window.fetch("/api/campaigns", { method: "POST" });
    });
    expect(screen.queryByText(READ_ONLY_PREVIEW_MESSAGE)).toBeNull();
  });

  it("shows one toast for a burst of refusals from a single action", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(403, { code: READ_ONLY_SESSION_CODE })),
    );
    mount();

    await act(async () => {
      await window.fetch("/api/a", { method: "POST" });
      await window.fetch("/api/b", { method: "POST" });
      await window.fetch("/api/c", { method: "POST" });
    });

    await waitFor(() => {
      expect(screen.getAllByText(READ_ONLY_PREVIEW_MESSAGE)).toHaveLength(1);
    });
  });
});
