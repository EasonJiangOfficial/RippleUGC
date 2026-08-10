// @vitest-environment jsdom
/**
 * app/posts/create/error.tsx — segment-level error boundary (hardening #57).
 *
 * Pins: a render throw inside the Auto Poster composer shows the
 * recoverable in-page error (never a raw stack trace), reports telemetry
 * exactly like app/error.tsx, "Try Again" calls reset(), the secondary
 * action goes to /dashboard, and a chunk-load-shaped error swaps in the
 * "new version" reload copy instead.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const { reportClientError } = vi.hoisted(() => ({ reportClientError: vi.fn() }));
vi.mock("@/lib/client-report", () => ({ reportClientError }));

import PostsCreateError from "@/app/posts/create/error";

let reloadSpy: ReturnType<typeof vi.fn>;
let hrefValue: string;

beforeEach(() => {
  vi.clearAllMocks();
  reloadSpy = vi.fn();
  hrefValue = "";
  Object.defineProperty(window, "location", {
    writable: true,
    value: {
      reload: reloadSpy,
      get href() {
        return hrefValue;
      },
      set href(v: string) {
        hrefValue = v;
      },
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PostsCreateError", () => {
  it("does NOT tell a blocked creator there is nothing to do", () => {
    // 2026-08-09: this card reached `.rac` mid-schedule ("it won't allow me to
    // schedule/post it"). The old copy — "there's nothing you need to do" —
    // was false: they were stuck, and the page had to be retried or reloaded.
    render(<PostsCreateError error={new Error("boom")} reset={vi.fn()} />);

    expect(screen.queryByText(/nothing you need to do/i)).not.toBeInTheDocument();
    // The two things that ARE true and useful.
    expect(
      screen.getByText(/Your scheduled posts and campaigns are safe/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/please try again/i)).toBeInTheDocument();
  });

  it("keeps the chunk-load copy actionable and unchanged", () => {
    // The stale-deploy branch was already honest — it must not drift with the
    // generic copy above.
    const error = Object.assign(new Error("Loading chunk 3 failed"), {
      name: "ChunkLoadError",
    });
    render(<PostsCreateError error={error} reset={vi.fn()} />);
    expect(
      screen.getByText(/Reload to get the latest version/i),
    ).toBeInTheDocument();
  });

  it("renders a recoverable message, never the raw error text", () => {
    const error = Object.assign(new Error("scheduledAt.toISOString is not a function"), {
      digest: "post-err-1",
    });

    render(<PostsCreateError error={error} reset={vi.fn()} />);

    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(screen.queryByText(/toISOString is not a function/i)).not.toBeInTheDocument();
    expect(screen.queryByText("post-err-1")).not.toBeInTheDocument();
  });

  it("reports telemetry once, matching app/error.tsx's kind", () => {
    const error = new Error("boom");
    render(<PostsCreateError error={error} reset={vi.fn()} />);

    expect(reportClientError).toHaveBeenCalledTimes(1);
    expect(reportClientError).toHaveBeenCalledWith("route-error", error);
  });

  it("Try Again calls reset()", () => {
    const reset = vi.fn();
    render(<PostsCreateError error={new Error("boom")} reset={reset} />);

    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("secondary action returns to /dashboard", () => {
    render(<PostsCreateError error={new Error("boom")} reset={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Go to Dashboard" }));
    expect(hrefValue).toBe("/dashboard");
  });

  it("a chunk-load-shaped error shows the reload variant instead", () => {
    const error = Object.assign(new Error("Loading chunk 3 failed"), {
      name: "ChunkLoadError",
    });
    render(<PostsCreateError error={error} reset={vi.fn()} />);

    expect(screen.getByText("A new version is available")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });
});
