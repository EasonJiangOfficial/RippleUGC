// @vitest-environment jsdom
/**
 * SectionErrorBoundary — lose ONE section, not the page.
 *
 * Added after a creator reported /posts/create rendering nothing but
 * "Something went wrong". A route-level `error.tsx` is the right backstop for
 * a broken ROUTE and the wrong granularity for a working surface: the Auto
 * Poster composes independently-fetched panels, and a bad payload in one of
 * them must not cost the creator the other two.
 *
 * These cases pin the contract the page depends on: the failing subtree is
 * replaced (not the siblings), the fallback is legible and retryable, retry
 * REMOUNTS rather than re-rendering the same broken state, and the section
 * name reaches telemetry — the thing whose absence made the original report
 * expensive to diagnose.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const { reportClientError } = vi.hoisted(() => ({ reportClientError: vi.fn() }));
vi.mock("@/lib/client-report", () => ({ reportClientError }));

import { SectionErrorBoundary } from "@/components/ui/SectionErrorBoundary";

/** Throws on render until `shouldThrow` is flipped by the test. */
let shouldThrow = true;
function Exploding() {
  if (shouldThrow) throw new Error("payload.map is not a function");
  return <div data-testid="recovered">recovered</div>;
}

beforeEach(() => {
  vi.clearAllMocks();
  shouldThrow = true;
  // React logs the caught error; keep the suite output readable.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("SectionErrorBoundary", () => {
  it("renders its children untouched when nothing throws", () => {
    shouldThrow = false;
    render(
      <SectionErrorBoundary name="planner" label="your planner">
        <Exploding />
      </SectionErrorBoundary>,
    );
    expect(screen.getByTestId("recovered")).toBeInTheDocument();
    expect(screen.queryByTestId("section-error-planner")).toBeNull();
    expect(reportClientError).not.toHaveBeenCalled();
  });

  it("replaces ONLY the failing section and leaves its siblings alone", () => {
    render(
      <div>
        <div data-testid="sibling">the composer</div>
        <SectionErrorBoundary name="planner" label="your planner">
          <Exploding />
        </SectionErrorBoundary>
      </div>,
    );

    expect(screen.getByTestId("section-error-planner")).toBeInTheDocument();
    // This is the whole point: the rest of the page is still usable.
    expect(screen.getByTestId("sibling")).toBeInTheDocument();
  });

  it("says what was lost, promises nothing false, and offers a retry", () => {
    render(
      <SectionErrorBoundary name="planner" label="your planner">
        <Exploding />
      </SectionErrorBoundary>,
    );
    const panel = screen.getByTestId("section-error-planner");
    expect(panel).toHaveTextContent("We couldn't show your planner.");
    expect(panel).toHaveTextContent("your posts and campaigns are safe");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    // Announced, so a screen-reader user is not left on a silently blank panel.
    expect(panel).toHaveAttribute("role", "alert");
  });

  it("never leaks the raw error text to the user", () => {
    render(
      <SectionErrorBoundary name="planner" label="your planner">
        <Exploding />
      </SectionErrorBoundary>,
    );
    expect(screen.queryByText(/payload\.map is not a function/)).toBeNull();
  });

  it("reports the error with the SECTION NAME so telemetry says where", () => {
    render(
      <SectionErrorBoundary name="composer" label="the composer">
        <Exploding />
      </SectionErrorBoundary>,
    );

    expect(reportClientError).toHaveBeenCalledTimes(1);
    const [kind, error, extra] = reportClientError.mock.calls[0];
    expect(kind).toBe("route-error");
    expect((error as Error).message).toBe("payload.map is not a function");
    expect((extra as { componentStack?: string }).componentStack).toContain(
      "[section:composer]",
    );
  });

  it("Try again REMOUNTS the subtree, so a fixed child renders again", () => {
    // A counter, not just "the fallback went away": a child that threw while
    // deriving from its own state must not be handed that same state back, so
    // the retry has to be a MOUNT. `useEffect` firing twice proves it.
    const mounts: number[] = [];
    function Counted() {
      React.useEffect(() => {
        mounts.push(1);
      }, []);
      return <Exploding />;
    }

    render(
      <SectionErrorBoundary name="planner" label="your planner">
        <Counted />
      </SectionErrorBoundary>,
    );
    expect(screen.getByTestId("section-error-planner")).toBeInTheDocument();
    expect(mounts).toHaveLength(0); // it threw before its effect could run

    shouldThrow = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(screen.getByTestId("recovered")).toBeInTheDocument();
    expect(screen.queryByTestId("section-error-planner")).toBeNull();
    expect(mounts).toHaveLength(1);
  });

  it("re-catches when the retry hits the same broken payload", () => {
    render(
      <SectionErrorBoundary name="planner" label="your planner">
        <Exploding />
      </SectionErrorBoundary>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    // Still broken → still the fallback, never an unhandled throw.
    expect(screen.getByTestId("section-error-planner")).toBeInTheDocument();
  });
});
