// @vitest-environment jsdom
/**
 * app/campaigns/[id]/error.tsx — segment-level error boundary (hardening #57).
 *
 * Pins: a render throw inside a campaign detail page shows the recoverable
 * in-page error (never a raw stack trace), reports telemetry exactly like
 * app/error.tsx, "Try Again" calls reset(), the secondary action returns to
 * the campaigns list (/posts/create?tab=campaigns), and a chunk-load-shaped
 * error swaps in the "new version" reload copy instead.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const { reportClientError } = vi.hoisted(() => ({ reportClientError: vi.fn() }));
vi.mock("@/lib/client-report", () => ({ reportClientError }));

import CampaignDetailError from "@/app/campaigns/[id]/error";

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

describe("CampaignDetailError", () => {
  it("renders a recoverable message, never the raw error text", () => {
    const error = Object.assign(new Error("Cannot read properties of undefined (reading 'map')"), {
      digest: "xyz789",
    });

    render(<CampaignDetailError error={error} reset={vi.fn()} />);

    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(screen.queryByText(/Cannot read properties/i)).not.toBeInTheDocument();
    expect(screen.queryByText("xyz789")).not.toBeInTheDocument();
  });

  it("reports telemetry once, matching app/error.tsx's kind", () => {
    const error = new Error("boom");
    render(<CampaignDetailError error={error} reset={vi.fn()} />);

    expect(reportClientError).toHaveBeenCalledTimes(1);
    expect(reportClientError).toHaveBeenCalledWith("route-error", error);
  });

  it("Try Again calls reset()", () => {
    const reset = vi.fn();
    render(<CampaignDetailError error={new Error("boom")} reset={reset} />);

    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("secondary action returns to the campaigns list, not a generic dashboard", () => {
    render(<CampaignDetailError error={new Error("boom")} reset={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Back to Campaigns" }));
    expect(hrefValue).toBe("/posts/create?tab=campaigns");
  });

  it("a chunk-load-shaped error shows the reload variant instead", () => {
    const error = Object.assign(new Error("Loading chunk 7 failed"), {
      name: "ChunkLoadError",
    });
    render(<CampaignDetailError error={error} reset={vi.fn()} />);

    expect(screen.getByText("A new version is available")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });
});
