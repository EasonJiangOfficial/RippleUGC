// @vitest-environment jsdom
/**
 * The onboarding page's behaviour: confetti ONCE when a finished creator comes
 * back (owner, 2026-08-26), and a page that is ALWAYS the roadmap.
 *
 * ⛳ THE "PUT AWAY" CASES MOVED TO THE 2026-09-04 RULING, not deleted. Owner:
 * *"everyone should get the onboarding roadmap page, people who are already
 * onboarded too"*, and the next day *"wheres onboarding in the nav bar"*. What
 * they used to assert — an empty container once put away — became a live blank
 * page the moment `app/roadmap/page.tsx` lost its redirect, because that
 * redirect was the early return's whole stated precondition. They now assert
 * the opposite, and the button they pressed is gone with the stamp's last job.
 * See `CreatorRoadmapPageBody`'s own docblock.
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
// Kept only so `next/navigation` resolves for anything this tree imports. The
// page no longer navigates: there is nothing left to leave for.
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

describe("CreatorRoadmapPageBody — put away hides NOTHING", () => {
  /**
   * ⛔ THE BLANK PAGE. This case is the inversion of "renders NOTHING once put
   * away", and it is written from a browser drive, not from the fixture: as a
   * MANUAL/MAX creator at 100% I pressed the product's own "Put onboarding
   * away", reloaded /roadmap, and got a `<main>` with 106 characters of HTML
   * and zero text while the sidebar still highlighted "Onboarding".
   *
   * The old assertion was not wrong when it was written — `app/roadmap/page.tsx`
   * redirected a dismissed creator away before this component was reached, and
   * its comment said so. The redirect was deleted by the 2026-09-04 ruling and
   * the early return was not, so a green test went on green-lighting a page
   * that had stopped working.
   */
  it("renders the FULL roadmap to a creator who put it away", () => {
    render(
      <CreatorRoadmapPageBody
        roadmap={roadmapFixture({ display: { celebrated: true, dismissed: true } })}
      />,
    );
    expect(screen.getByTestId("roadmap-card")).toBeTruthy();
    expect(screen.getByTestId("roadmap-celebration")).toBeTruthy();
    // ⛳ AND NO "How to use Ripple" LINK (2026-09-05). One stood here for the
    // four hours /roadmap/course existed. Owner: *"cancel this course thing,
    // revert it to the video in the onbaridng"*, then *"revert the row"* — the
    // lessons play in the step row, so a link to a second page would point at a
    // route that no longer exists. Asserted, not merely dropped: a dead link on
    // the page a put-away creator was just given back is the defect this whole
    // case is about.
    expect(screen.queryByTestId("roadmap-course-link")).toBeNull();
  });

  it("offers no put-away button at all — the stamp drives nothing a creator sees", () => {
    // `roadmapDismissedAt` drove three things: this component's early return,
    // the Sidebar row and the /roadmap redirect. The 2026-09-04 ruling deleted
    // the last two, and the dashboard card never read it (it self-hides at
    // `done >= total`). A button whose only effect was the blank page above is
    // the defect, not the feature.
    render(
      <CreatorRoadmapPageBody
        roadmap={roadmapFixture({ display: { celebrated: true, dismissed: false } })}
      />,
    );
    expect(screen.queryByTestId("roadmap-dismiss")).toBeNull();
    expect(screen.queryByRole("button", { name: /put onboarding away/i })).toBeNull();
    // Nothing is written either: the only PATCH this page still makes is the
    // celebration stamp, and this fixture has already celebrated.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it("still shows the list to a DISMISSED creator whose roadmap re-opened", () => {
    // ⛳ THE BLANK-PAGE PING-PONG, reproduced live 2026-08-31 on a real local
    // account: onboarding had been put away, then the Discord step started
    // applying, so `nextStep` was non-null again. AppLayout bounced /dashboard
    // -> /roadmap and the page redirected /roadmap -> /dashboard, so the
    // creator was served an empty content area and could not use the product.
    // Both halves are gone now; this pins the honest checklist either way.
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
    // Not finished, so no celebration — that half is unchanged.
    expect(screen.queryByTestId("roadmap-celebration")).toBeNull();
  });
});
