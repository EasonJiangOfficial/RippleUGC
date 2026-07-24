// @vitest-environment jsdom
/**
 * Onboarding Step 6 (StepTour) — 'Auto Poster' copy-sweep pin.
 *
 * Owner directive (verbatim): "Changes to Add to Auto Poster instead of Post
 * Planner" — the tour panel that used to be titled "The post planner" must
 * now read "The Auto Poster".
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// framer-motion: render plain elements (same cached-passthrough pattern as
// StepTourDriveConnect.component.test.tsx — an uncached Proxy mock remounts
// the subtree on every re-render).
vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  const cache = new Map<PropertyKey, React.FC<{ children?: React.ReactNode }>>();
  return {
    motion: new Proxy(
      {},
      {
        get: (_target, key) => {
          let comp = cache.get(key);
          if (!comp) {
            comp = ({ children }: { children?: React.ReactNode }) =>
              ReactMod.createElement("div", {}, children);
            cache.set(key, comp);
          }
          return comp;
        },
      },
    ),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

import { StepTour } from "@/components/onboarding/StepTour";

type TourProps = React.ComponentProps<typeof StepTour>;
const campaign = { id: "camp_1", name: "Test Campaign" } as unknown as TourProps["campaign"];

function installFetch() {
  const fetchMock = vi.fn(() =>
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ isPro: true, driveLinked: false }),
    } as unknown as Response),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("StepTour — 'Auto Poster' copy sweep", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("titles the second tour panel 'The Auto Poster' (not 'The post planner')", () => {
    installFetch();
    render(
      <StepTour campaign={campaign} onFinish={vi.fn()} finishing={false} onBack={vi.fn()} />,
    );

    // The panel-rail dot's aria-label is the panel title itself.
    const dot = screen.getByRole("button", { name: "The Auto Poster" });
    expect(dot).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /post planner/i })).not.toBeInTheDocument();

    // Jump to that panel and confirm the visible heading matches too.
    fireEvent.click(dot);
    expect(
      screen.getByRole("heading", { name: "The Auto Poster", level: 3 }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/post planner/i)).not.toBeInTheDocument();
  });
});
