// @vitest-environment jsdom
/**
 * The onboarding page's two owner-requested behaviours (2026-08-26):
 * confetti ONCE when a finished creator comes back, and a button that puts the
 * page away without touching what the roadmap actually reports.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CreatorRoadmapPageBody } from "../CreatorRoadmapPageBody";
import type { CreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

// The checklist itself has its own suite; stub it so these cases are about the
// celebration and the dismissal and nothing else.
vi.mock("../CreatorOnboardingRoadmapCard", () => ({
  CreatorOnboardingRoadmapCard: () => <div data-testid="roadmap-card" />,
}));
// The dismissal LEAVES the page now (matching the editor's `putAway`): the
// early return below renders nothing, and app/roadmap/page.tsx only redirects a
// dismissed creator on a SERVER render, so without this the creator sat on a
// blank page.
const routerReplace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace, push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/components/ui/Confetti", () => ({
  Confetti: ({ active }: { active: boolean }) =>
    active ? <div data-testid="confetti" /> : null,
}));

const step = {
  id: "campaign" as const,
  title: "Set up your deal",
  description: "d",
  href: "/campaigns",
  completed: true,
  skipped: false,
};

function roadmapFixture(
  over: Partial<CreatorOnboardingRoadmap> = {},
): CreatorOnboardingRoadmap {
  return {
    steps: [step],
    trail: [{ status: "done", completed: true }],
    done: 1,
    total: 1,
    pct: 100,
    nextStep: null,
    focusMode: false,
    requiresDrive: false,
    driveLinked: false,
    effectivePlan: "LITE",
    navRules: {},
    display: { celebrated: false, dismissed: false },
    ...over,
  } as CreatorOnboardingRoadmap;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** The PATCH bodies this component sent, parsed. */
function patchBodies(): unknown[] {
  return fetchMock.mock.calls.map((c) => JSON.parse(String(c[1].body)));
}

describe("CreatorRoadmapPageBody — the celebration", () => {
  it("fires once on a finished, never-celebrated roadmap and stamps it", async () => {
    render(<CreatorRoadmapPageBody roadmap={roadmapFixture()} />);
    expect(screen.getByTestId("confetti")).toBeTruthy();
    expect(screen.getByTestId("roadmap-celebration")).toBeTruthy();
    await waitFor(() =>
      expect(patchBodies()).toContainEqual({ roadmapCelebrated: true }),
    );
    expect(fetchMock.mock.calls[0][0]).toBe("/api/user/profile");
  });

  it("does NOT fire again once the server says it already played", () => {
    render(
      <CreatorRoadmapPageBody
        roadmap={roadmapFixture({ display: { celebrated: true, dismissed: false } })}
      />,
    );
    // Still finished, still says so - just no burst. A burst every visit is
    // noise, not celebration.
    expect(screen.queryByTestId("confetti")).toBeNull();
    expect(screen.getByTestId("roadmap-celebration")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not fire mid-onboarding, and offers no dismiss button there", () => {
    render(
      <CreatorRoadmapPageBody
        roadmap={roadmapFixture({
          done: 0,
          pct: 0,
          nextStep: { ...step, completed: false },
          steps: [{ ...step, completed: false }],
        })}
      />,
    );
    expect(screen.queryByTestId("confetti")).toBeNull();
    expect(screen.queryByTestId("roadmap-celebration")).toBeNull();
    // Nothing to put away yet, and hiding it would hide the creator's own way
    // through the gate that is still holding them.
    expect(screen.queryByTestId("roadmap-dismiss")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats an ABSENT display stamp as already celebrated", () => {
    // A fixture or a client-side rebuild resolved no stamp. Guessing "not yet"
    // would replay the burst on every render of an unresolved roadmap.
    render(<CreatorRoadmapPageBody roadmap={roadmapFixture({ display: undefined })} />);
    expect(screen.queryByTestId("confetti")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("CreatorRoadmapPageBody — the dismissal", () => {
  it("hides the checklist and persists the dismissal", async () => {
    const user = userEvent.setup();
    render(
      <CreatorRoadmapPageBody
        roadmap={roadmapFixture({ display: { celebrated: true, dismissed: false } })}
      />,
    );
    await user.click(screen.getByTestId("roadmap-dismiss"));
    await waitFor(() => expect(screen.queryByTestId("roadmap-card")).toBeNull());
    expect(patchBodies()).toContainEqual({ roadmapDismissed: true });
  });

  it("renders NOTHING once put away, not a farewell card", () => {
    // ⚠️ RE-EXPRESSED 2026-08-28. This asserted a "You put this away" page with
    // a bring-it-back button, and the owner was shown exactly that: *"you
    // misunderstand me, after onboaridng is put away the onboarding page
    // sho8uld no longer show up"*. A placeholder explaining its own absence IS
    // the page still showing up.
    //
    // `app/roadmap/page.tsx` now redirects a dismissed creator to /dashboard
    // before this component is reached, so this branch only fires in the same
    // tick as an optimistic dismissal — the press, before the router moves.
    // It must render nothing rather than flash a card on the way out.
    const { container } = render(
      <CreatorRoadmapPageBody
        roadmap={roadmapFixture({ display: { celebrated: true, dismissed: true } })}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId("roadmap-card")).toBeNull();
    expect(screen.queryByTestId("confetti")).toBeNull();
    // The undo moved to Settings -> Setup Guide, because this page is the thing
    // being removed and cannot host its own way back.
    expect(screen.queryByRole("button", { name: /bring onboarding back/i })).toBeNull();
  });

  it("still shows the list to a DISMISSED creator whose roadmap re-opened", async () => {
    // ⛳ THE BLANK-PAGE PING-PONG, reproduced live 2026-08-31 on a real local
    // account: onboarding had been put away, then the Discord step started
    // applying (the deployment configured DISCORD_BOT_TOKEN +
    // DISCORD_COMMUNITY_GUILD_ID), so `nextStep` was non-null again.
    // AppLayout bounced /dashboard -> /roadmap and the page redirected
    // /roadmap -> /dashboard, so the creator was served an empty content area
    // and could not use the product.
    //
    // `app/roadmap/page.tsx` now only redirects a dismissed creator who is
    // FINISHED, so an unfinished one reaches this component on purpose - and
    // it must render the honest checklist, not the same blank page.
    render(
      <CreatorRoadmapPageBody
        roadmap={roadmapFixture({
          display: { celebrated: true, dismissed: true },
          steps: [{ ...step, completed: false }],
          trail: [{ status: "upcoming", completed: false }],
          done: 0,
          pct: 0,
          nextStep: { ...step, completed: false },
        })}
      />,
    );
    expect(screen.getByTestId("roadmap-card")).toBeTruthy();
    // Not finished, so neither the celebration nor the put-away button belongs.
    expect(screen.queryByTestId("roadmap-celebration")).toBeNull();
    expect(screen.queryByTestId("roadmap-dismiss")).toBeNull();
  });

  it("rolls the optimistic hide back when the write fails", async () => {
    fetchMock.mockResolvedValue({ ok: false });
    const user = userEvent.setup();
    render(
      <CreatorRoadmapPageBody
        roadmap={roadmapFixture({ display: { celebrated: true, dismissed: false } })}
      />,
    );
    await user.click(screen.getByTestId("roadmap-dismiss"));
    // A dismissal the server never stored must not look stored: the next page
    // load would bring the checklist straight back and read as a broken button.
    await waitFor(() => expect(screen.getByTestId("roadmap-card")).toBeTruthy());
    // ...and it must not navigate away either. Leaving on a write that failed
    // would tell the creator the page is gone when it is not.
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it("leaves the page once the dismissal is accepted", async () => {
    const user = userEvent.setup();
    render(
      <CreatorRoadmapPageBody
        roadmap={roadmapFixture({ display: { celebrated: true, dismissed: false } })}
      />,
    );
    await user.click(screen.getByTestId("roadmap-dismiss"));
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/dashboard"));
  });
});
