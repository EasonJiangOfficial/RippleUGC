// @vitest-environment jsdom
/**
 * The onboarding page's behaviour: confetti ONCE when a finished creator comes
 * back (owner, 2026-08-26), and a page that is ALWAYS the roadmap.
 *
 * ⛳ THE "PUT AWAY" CASES MOVED AGAIN, 2026-09-06, and neither move deleted the
 * lesson before it. Owner, shown a 100%-complete page: *"You should be able to
 * dismiss it. This page should not stay there. Videos will always be in
 * settings."*
 *
 * So the button is back — but the 2026-09-05 assertion it once fought with
 * STAYS, because that one was written from a browser drive: a dismissed creator
 * must still be served the FULL roadmap, never the 106 characters of empty
 * `<main>` that `if (dismissed) return null` produced. The two are compatible
 * exactly one way, and that way is the design: dismissal hides the NAV ROW
 * (`creatorRoadmapHidden`), never this page. See the component's own docblock.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CreatorRoadmapPageBody } from "../CreatorRoadmapPageBody";
import type { CreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";
const useSession = vi.hoisted(() => vi.fn());
const adminActAs = vi.hoisted(() => vi.fn());
const viewAs = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({ useSession: () => useSession() }));
vi.mock("@/lib/admin/use-admin-impersonation", () => ({ useAdminImpersonationStatus: () => adminActAs() }));
vi.mock("@/lib/community/use-impersonation", () => ({ useImpersonationStatus: () => viewAs() }));

// The checklist itself has its own suite; stub it so these cases are about the
// celebration and the dismissal and nothing else.
vi.mock("../CreatorOnboardingRoadmapCard", () => ({
  CreatorOnboardingRoadmapCard: () => <div data-testid="roadmap-card" />,
}));
// The page LEAVES on an accepted dismissal, exactly as the editor's `putAway`
// does — it still renders for a dismissed creator, so without the navigation
// the press would look like it did nothing at all.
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
  useSession.mockReturnValue({ data: { user: { role: "CREATOR", teamMemberships: [] } } });
  adminActAs.mockReturnValue({ impersonating: false, loading: false, status: "not-impersonating" });
  viewAs.mockReturnValue({ impersonating: false, loading: false });
  fetchMock = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetchMock);
});

it.each(["EDITOR", "HEAD_EDITOR"])("removes a mounted creator roadmap when session gains %s", role => {
  const view = render(<CreatorRoadmapPageBody roadmap={roadmapFixture()} />);
  expect(screen.getByTestId("roadmap-card")).toBeTruthy();
  useSession.mockReturnValue({ data: { user: { role: "CREATOR", teamMemberships: [{ role }] } } });
  view.rerender(<CreatorRoadmapPageBody roadmap={roadmapFixture()} />);
  expect(screen.queryByTestId("roadmap-card")).toBeNull();
  expect(routerReplace).toHaveBeenCalledWith("/editor");
});

it("keeps the effective creator roadmap during a validated admin act-as session", () => {
  useSession.mockReturnValue({ data: { user: { role: "CREATOR", teamMemberships: [{ role: "EDITOR" }] } } });
  adminActAs.mockReturnValue({ impersonating: true, loading: false, status: "impersonating" });
  render(<CreatorRoadmapPageBody roadmap={roadmapFixture()} />);
  expect(screen.getByTestId("roadmap-card")).toBeTruthy();
  expect(routerReplace).not.toHaveBeenCalledWith("/editor");
});

it("hides a server-rendered creator roadmap without redirecting while admin act-as status is unknown", () => {
  useSession.mockReturnValue({ data: { user: { role: "CREATOR", teamMemberships: [{ role: "EDITOR" }] } } });
  adminActAs.mockReturnValue({ impersonating: false, loading: false, status: "error" });
  render(<CreatorRoadmapPageBody roadmap={roadmapFixture()} />);
  expect(screen.queryByTestId("roadmap-card")).toBeNull();
  expect(screen.getByText(/could not verify your workspace/i)).toBeTruthy();
  expect(routerReplace).not.toHaveBeenCalledWith("/editor");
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
  it("renders the FULL roadmap to a creator who put it away, and offers no second press", () => {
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
    // Already away: the button is spent, and a second press would re-stamp a
    // column that is already set.
    expect(screen.queryByTestId("roadmap-dismiss")).toBeNull();
  });

  it("offers the put-away button at 100%, writes the stamp, and leaves", async () => {
    // ⛳ MOVED FROM "offers no put-away button at all" (2026-09-05). Owner,
    // 2026-09-06: *"You should be able to dismiss it."*
    render(
      <CreatorRoadmapPageBody
        roadmap={roadmapFixture({ display: { celebrated: true, dismissed: false } })}
      />,
    );
    await userEvent.click(screen.getByTestId("roadmap-dismiss"));

    // ONE write, the display stamp, and it goes to the SERVER — the owner opens
    // this on more than one device, so localStorage would not carry it.
    await waitFor(() =>
      expect(patchBodies()).toEqual([{ roadmapDismissed: true }]),
    );
    expect(fetchMock.mock.calls[0][0]).toBe("/api/user/profile");
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/dashboard"));
  });

  it("does NOT leave, and keeps the button, when the write is refused", async () => {
    // Best effort means a failed PATCH costs a repeated press — never a
    // dismissal the creator believes landed beside a nav row that never moved.
    fetchMock.mockResolvedValue({ ok: false });
    render(
      <CreatorRoadmapPageBody
        roadmap={roadmapFixture({ display: { celebrated: true, dismissed: false } })}
      />,
    );
    await userEvent.click(screen.getByTestId("roadmap-dismiss"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(routerReplace).not.toHaveBeenCalled();
    expect(screen.getByTestId("roadmap-dismiss")).toBeTruthy();
  });

  it("never promises the page stays", () => {
    // The retracted sentence, asserted gone by its own words: the copy that
    // made the owner file this ruling said "This page stays here". The
    // "your videos stay in Settings" promise went with the step videos
    // (owner, 2026-09-16).
    render(<CreatorRoadmapPageBody roadmap={roadmapFixture()} />);
    const card = screen.getByTestId("roadmap-celebration").textContent ?? "";
    expect(card).not.toMatch(/page stays here/i);
    expect(card).not.toMatch(/your videos stay in Settings/i);
    expect(document.body.textContent ?? "").not.toMatch(/page stays here/i);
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

 it("shows and acknowledges this rollout after rendering a finished, previously dismissed roadmap", async () => {
   const version = "2026-09-07T07:00:00.000Z";
   const fetcher = vi.fn().mockResolvedValue({ok:true});
   vi.stubGlobal("fetch", fetcher);
   const saved = roadmapFixture({display:{celebrated:true,dismissed:true,rolloutPending:true,rolloutVersion:version}});
   render(<CreatorRoadmapPageBody roadmap={saved} />);
   expect(screen.getByText(/Your completed steps are saved/)).toBeInTheDocument();
   expect(screen.getByTestId("roadmap-card")).toBeInTheDocument();
   await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/creator/onboarding-roadmap/rollout-seen", expect.objectContaining({method:"POST",body:JSON.stringify({version})})));
   expect(saved.done).toBe(1);
   expect(saved.display?.dismissed).toBe(true);
   expect(screen.queryByTestId("confetti")).not.toBeInTheDocument();
 });
 it("keeps the guide visible and retries a failed visit receipt", async () => {
   const fetcher = vi.fn().mockResolvedValueOnce({ok:false}).mockResolvedValue({ok:true});
   vi.stubGlobal("fetch", fetcher);
   render(<CreatorRoadmapPageBody roadmap={roadmapFixture({display:{celebrated:true,dismissed:true,rolloutPending:true,rolloutVersion:"2026-09-07T07:00:00.000Z"}})} />);
   const retry = await screen.findByRole("button", {name:"Try again"});
   expect(screen.getByTestId("roadmap-card")).toBeInTheDocument();
   await userEvent.setup().click(retry);
   await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
   expect(routerReplace).not.toHaveBeenCalled();
 });

it("does not acknowledge another creator's roadmap in a read-only view", () => {
 const fetcher=vi.fn();vi.stubGlobal("fetch",fetcher);
 render(<CreatorRoadmapPageBody suppressRolloutNotice roadmap={roadmapFixture({display:{celebrated:true,dismissed:true,rolloutPending:true,rolloutVersion:"2026-09-07T07:00:00.000Z"}})} />);
 expect(fetcher).not.toHaveBeenCalled();
 expect(screen.queryByText(/Your completed steps are saved/)).toBeNull();
 expect(screen.getByTestId("roadmap-card")).toBeInTheDocument();
});

describe("CreatorRoadmapPageBody — the welcome video sits above the roadmap", () => {
  const video = {
    lessonId: "welcome-1",
    title: "Welcome to Ripple",
    videoUrl: "https://signed.example/welcome.mp4",
    durationSec: 89,
  };

  it("renders data-testid=roadmap-welcome-video when welcomeVideo is set", () => {
    render(<CreatorRoadmapPageBody roadmap={roadmapFixture({ welcomeVideo: video })} />);
    const section = screen.getByTestId("roadmap-welcome-video");
    expect(section).toBeTruthy();
    expect(screen.getByTestId("welcome-video-player")).toHaveAttribute("src", video.videoUrl);
  });

  it("omits the player when welcomeVideo is null", () => {
    render(<CreatorRoadmapPageBody roadmap={roadmapFixture({ welcomeVideo: null })} />);
    expect(screen.queryByTestId("roadmap-welcome-video")).toBeNull();
    expect(screen.queryByTestId("welcome-video-player")).toBeNull();
  });
});
