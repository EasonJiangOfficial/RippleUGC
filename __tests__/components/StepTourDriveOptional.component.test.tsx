// @vitest-environment jsdom
/**
 * Onboarding Step 6 (StepTour) — GOOGLE DRIVE IS OFFERED, NEVER REQUIRED.
 *
 * Owner, 2026-08-08, verbatim: "For the new onboarding flow don't require
 * people to connect their Google Drive. I'm moving away from that onto just
 * using Ripple."
 *
 * The signup wizard's tour is the OTHER half of that directive — the creator
 * onboarding ROADMAP is pinned in lib/creator/__tests__/no-drive-onboarding.test.ts,
 * and this file pins the wizard.
 *
 * What was actually wrong here: the tour never BLOCKED on Drive (Next has
 * always advanced), but its success line read "Google Drive linked — the
 * planner is unlocked." and its module docblock described Drive as one of "the
 * mandatory pages" that "satisfies" a "planner Drive gate". NO SUCH GATE HAS
 * EVER EXISTED — nothing in the planner, in NAV_RULES, or in the onboarding
 * roadmap reads `driveLinked` as a prerequisite. So the copy invented a
 * requirement and then congratulated the creator for clearing it.
 *
 * These cases are behavioural (rendered text and real clicks), not grep, so
 * they cannot be satisfied by a comment.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// framer-motion: render plain elements. The per-tag component is CACHED so
// `motion.div` keeps a stable identity across renders — an uncached Proxy
// makes React treat every re-render as a new element type and remount the
// subtree. Same pattern as StepTourDriveConnect.component.test.tsx.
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

function installFetch(driveLinked: boolean) {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ isPro: true, driveLinked }),
      } as unknown as Response),
    ),
  );
}

function renderTour() {
  return render(
    <StepTour campaign={campaign} onFinish={vi.fn()} finishing={false} onBack={vi.fn()} />,
  );
}

/** Visit every panel and return the union of all text the creator can read. */
function allPanelText(): string {
  let text = "";
  for (const title of ["Your campaign page", "The Auto Poster", "Google Drive", "Finances"]) {
    fireEvent.click(screen.getByRole("button", { name: title }));
    text += " " + (document.body.textContent ?? "");
  }
  return text;
}

describe("StepTour — Drive is optional, and the tour never says otherwise", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("NEVER claims Drive unlocks the planner — UNLINKED state", () => {
    installFetch(false);
    const text = (renderTour(), allPanelText());
    expect(text).not.toMatch(/planner is unlocked/i);
    expect(text).not.toMatch(/unlock the (post )?planner/i);
    expect(text).not.toMatch(/(link|connect).{0,40}drive.{0,40}to unlock/i);
  });

  it("NEVER claims Drive unlocks the planner — LINKED state (where the false claim actually lived)", async () => {
    // ⚠️ MUST AWAIT. The success branch only renders after the `/api/user/plan?drive=1`
    // fetch resolves and `drive.linked` flips. Asserting synchronously here
    // would pass against the OLD copy too, because the branch under test would
    // never have rendered — a guard that cannot fail.
    installFetch(true);
    renderTour();
    fireEvent.click(screen.getByRole("button", { name: "Google Drive" }));
    const success = await screen.findByText(/Google Drive linked/i);
    expect(success).toBeInTheDocument();

    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/planner is unlocked/i);
    expect(text).not.toMatch(/unlock the (post )?planner/i);
    expect(text).not.toMatch(/unlocked/i);
  });

  it("says Drive is optional and skippable, in words, on the Drive panel", () => {
    installFetch(false);
    renderTour();
    fireEvent.click(screen.getByRole("button", { name: "Google Drive" }));
    const panelText = document.body.textContent ?? "";
    expect(panelText).toMatch(/optional/i);
    expect(panelText).toMatch(/skip this/i);
    // No obligation language anywhere on this panel.
    expect(panelText).not.toMatch(/\byou must\b|\brequired\b|\bmandatory\b/i);
  });

  it("the tour advances past the Drive panel WITHOUT connecting anything", () => {
    // The non-blocking property, exercised rather than asserted about: land on
    // the Drive panel unlinked, press Next, and arrive at Finances with no
    // OAuth popup ever opened.
    installFetch(false);
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    renderTour();

    fireEvent.click(screen.getByRole("button", { name: "Google Drive" }));
    expect(screen.getByRole("heading", { name: "Google Drive", level: 3 })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Next/ }));
    expect(screen.getByRole("heading", { name: "Finances", level: 3 })).toBeInTheDocument();
    // Finances is the LAST panel, so the wizard can be completed from here.
    expect(screen.getByRole("button", { name: /Go to your campaign/ })).toBeInTheDocument();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("names the in-Ripple upload as the way videos get in (what replaced Drive)", () => {
    // A tour that drops the Drive requirement without naming the direct path
    // would leave a new creator with no stated way to get a video in.
    installFetch(false);
    renderTour();
    fireEvent.click(screen.getByRole("button", { name: "The Auto Poster" }));
    const panelText = document.body.textContent ?? "";
    expect(panelText).toMatch(/upload/i);
    expect(panelText).toMatch(/from your computer/i);
  });
});
