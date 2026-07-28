// @vitest-environment jsdom
/**
 * app/finances/error.tsx — segment-level error boundary (hardening #57).
 *
 * Pins: a render throw inside /finances shows the recoverable in-page error
 * (never a raw stack trace), reports telemetry exactly like app/error.tsx,
 * "Try Again" calls reset(), the secondary action goes to /dashboard, and a
 * chunk-load-shaped error swaps in the "new version" reload copy instead.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const { reportClientError } = vi.hoisted(() => ({ reportClientError: vi.fn() }));
vi.mock("@/lib/client-report", () => ({ reportClientError }));

import FinancesError from "@/app/finances/error";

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

describe("FinancesError", () => {
  it("renders a recoverable message, never the raw error text", () => {
    const error = Object.assign(new Error("prisma: connection terminated unexpectedly"), {
      digest: "abc123",
    });
    const reset = vi.fn();

    render(<FinancesError error={error} reset={reset} />);

    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(screen.queryByText(/prisma: connection terminated/i)).not.toBeInTheDocument();
    expect(screen.queryByText("abc123")).not.toBeInTheDocument();
  });

  it("reports telemetry once, matching app/error.tsx's kind", () => {
    const error = new Error("boom");
    render(<FinancesError error={error} reset={vi.fn()} />);

    expect(reportClientError).toHaveBeenCalledTimes(1);
    expect(reportClientError).toHaveBeenCalledWith("route-error", error);
  });

  it("Try Again calls reset()", () => {
    const reset = vi.fn();
    render(<FinancesError error={new Error("boom")} reset={reset} />);

    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("secondary action returns to /dashboard", () => {
    render(<FinancesError error={new Error("boom")} reset={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Go to Dashboard" }));
    expect(hrefValue).toBe("/dashboard");
  });

  it("a chunk-load-shaped error shows the reload variant instead", () => {
    const error = Object.assign(new Error("Loading chunk 42 failed"), {
      name: "ChunkLoadError",
    });
    render(<FinancesError error={error} reset={vi.fn()} />);

    expect(screen.getByText("A new version is available")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });
});
