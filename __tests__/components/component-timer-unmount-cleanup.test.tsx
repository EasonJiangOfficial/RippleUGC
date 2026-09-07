// @vitest-environment jsdom
/**
 * Timers armed in event handlers must not outlive the component.
 *
 * WHY. A `setTimeout` armed inside a click/OAuth handler is unreachable from
 * React's `useEffect` cleanup contract, so it stays armed after unmount and
 * then calls `setState` into a torn-down tree. Under vitest that can fire
 * AFTER the environment is disposed and surface as an unhandled rejection —
 * a suite with zero failed tests and `Errors 1 error` still EXITS 1 (the
 * #745 class, already paid for twice in this repo).
 *
 * Most of the sweep this file belongs to is cosmetic (2-second `setCopied`
 * resets). Two were not, and only those two are guarded here:
 *
 *   1. StepTour's `pollDrive` — a real loop (up to 15 attempts, 2s apart)
 *      that keeps FETCHING and calling setState after the user leaves
 *      onboarding. Guarded below with a real mount/unmount.
 *   2. PlannerSlideout's SSE `onerror` fallback — a 5s refetch that calls
 *      `setExistingPost`. The slideout needs a very large prop surface and
 *      a fake EventSource to mount, so it is guarded as a SOURCE assertion
 *      in the style of PlannerSlideoutDraftAffordances.test.ts. Honestly
 *      graded: weaker than the mount test above, stronger than nothing.
 */
import React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// Same cached-proxy framer-motion stub as StepTourDriveConnect.component.tsx —
// a fresh component per access remounts the subtree between queries.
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

/** Pro + NEVER linked, so `pollDrive` runs its full attempt budget. */
function installFetch() {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/user/plan")) {
      return Promise.resolve({
        ok: true,
        // `softwareFeaturesAvailable` — the field GET /api/user/plan actually
        // returns (lib/plan.ts). The retired `isPro` shape left `canConnect`
        // false, which swaps the Connect button out from under this walk.
        json: () =>
          Promise.resolve({
            softwareFeaturesAvailable: true,
            driveLinked: false,
          }),
      } as unknown as Response);
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({}),
    } as unknown as Response);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const POLL_INTERVAL_MS = 2_000;

describe("StepTour — the Drive link poller stops when onboarding unmounts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("issues no further /api/user/plan polls after unmount", async () => {
    const fetchMock = installFetch();
    const popup = { closed: false } as unknown as Window & { closed: boolean };
    vi.spyOn(window, "open").mockReturnValue(popup as Window);

    const { unmount } = render(
      <StepTour
        campaign={campaign}
        onFinish={vi.fn()}
        finishing={false}
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Google Drive" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Connect Google Drive/i }),
    );

    // A SUCCESSFUL completion signal (no errorReason) is what starts pollDrive.
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "oauth_signal",
        newValue: JSON.stringify({
          type: "oauth_complete",
          platform: "google-drive",
          ts: Date.now(),
        }),
      }),
    );

    // Wait until the poller is demonstrably running — otherwise the assertion
    // below could pass vacuously against a loop that never started.
    const atSignal = fetchMock.mock.calls.length;
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(atSignal), {
      timeout: 3_000,
    });

    unmount();
    const atUnmount = fetchMock.mock.calls.length;

    // Two whole poll intervals of quiet. Against the un-cancelled loop the
    // sleep timer survives unmount and fires at least one more fetch here.
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS * 2 + 500));

    expect(fetchMock.mock.calls.length).toBe(atUnmount);
  }, 15_000);
});

describe("PlannerSlideout — the SSE error-fallback refetch is effect-scoped", () => {
  const source = readFileSync(
    path.join(process.cwd(), "components/posts/PlannerSlideout.tsx"),
    "utf8",
  );

  it("holds the 5s onerror refetch in a variable the effect cleanup clears", () => {
    // The timer must be captured…
    expect(source).toMatch(/fallbackTimer\s*=\s*setTimeout\(/);
    // …and the same effect's cleanup must close the stream AND clear it.
    const cleanup = source.match(
      /return \(\) => \{[\s\S]{0,200}?eventSource\.close\(\);[\s\S]{0,200}?\};/,
    );
    expect(cleanup).not.toBeNull();
    expect(cleanup?.[0]).toContain("clearTimeout(fallbackTimer)");
  });

  it("has no bare setTimeout left inside the SSE effect", () => {
    const effect = source.slice(
      source.indexOf("new EventSource(`/api/posts/"),
      source.indexOf("// Post-mutation refetch used by every save"),
    );
    expect(effect).not.toMatch(/(?<!fallbackTimer = )setTimeout\(/);
  });
});
