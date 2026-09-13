// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { CreatorOnboardingRoadmapCard } from "../CreatorOnboardingRoadmapCard";

vi.mock("../useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: vi.fn(),
}));

vi.mock("@/components/community/RoadmapJourneyTrack", () => ({
  RoadmapJourneyTrack: () => <div data-testid="journey-track" />,
}));

vi.mock("../CreatorStepVideo", () => ({
  CreatorStepVideo: ({ video }: { video: { lessonId: string } }) => (
    <div data-testid={`step-video-${video.lessonId}`} />
  ),
}));

import { useCreatorOnboardingRoadmap } from "../useCreatorOnboardingRoadmap";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const mockHook = useCreatorOnboardingRoadmap as unknown as ReturnType<typeof vi.fn>;

/**
 * UPDATED 2026-08-08 — the middle entry used to be
 * `{ id: "drive", title: "Connect posting source", href: "/posts/create" }`.
 * The owner dropped the Google Drive onboarding requirement ("I'm moving away
 * from that onto just using Ripple"), so the step is gone from
 * `CreatorOnboardingStepId` entirely. It is replaced here by the "publish"
 * step, which INHERITED its job — "this is how videos get in" — and whose
 * href now points at the in-Ripple composer (`?tab=new`, the "Choose a video
 * file" drop zone wired to POST /api/videos/presign). The fixture keeps three
 * steps so every index-based case below still exercises first / middle / last.
 */
const roadmap = {
  steps: [
    { id: "campaign", title: "Set up your deal", description: "d", href: "/campaigns", completed: false, skipped: false },
    { id: "accounts", title: "Connect your accounts", description: "d", href: ACCOUNTS_SURFACE_PATH, completed: false, skipped: false },
    { id: "publish", title: "Publish your first video", description: "d", href: "/posts/create?tab=new", completed: false, skipped: false },
  ],
  trail: [
    { status: "upcoming" as const, completed: false },
    { status: "upcoming" as const, completed: false },
    { status: "upcoming" as const, completed: false },
  ],
  done: 0,
  total: 3,
  pct: 0,
  nextStep: { id: "campaign", title: "Set up your deal", description: "d", href: "/campaigns", completed: false, skipped: false },
  focusMode: true,
  requiresDrive: false,
  driveLinked: false,
  effectivePlan: "FREE" as const,
};

describe("CreatorOnboardingRoadmapCard", () => {
  it("returns null while loading", () => {
    mockHook.mockReturnValue({ roadmap: null, loading: true, reload: vi.fn() });
    const { container } = render(<CreatorOnboardingRoadmapCard />);
    expect(container.firstChild).toBeNull();
  });

  it("shows getting started steps", () => {
    mockHook.mockReturnValue({ roadmap, loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard />);
    expect(screen.getByText("Getting started")).toBeInTheDocument();
    expect(screen.getByText("Set up your deal")).toBeInTheDocument();
  });

  /**
   * REGRESSION (owner-reported 2026-08-01): "I connected my Google Drive and
   * the roadmap completely disappeared off the auto posting page."
   *
   * The gate used to be `!roadmap.focusMode && compact && !alwaysShow`. Both
   * halves came from ONE fact — CreatorWorkspaceHub renders
   * `compact={!focusMode}` — so they flipped together and the card could never
   * render again once focus mode cleared, no matter how much was left to do.
   *
   * And focusMode clears EARLY: it is `!planDone`, which completes the moment a
   * planner row exists. The Drive step links to /posts/create; rendering the
   * planner auto-POSTs /api/posts/ensure-daily; those placeholder rows are
   * written `status: "SCHEDULED"` because PostStatus has no DRAFT member. So
   * doing step 2 silently completed step 4 and hid the whole checklist with
   * "Connect your accounts" and "Publish your first video" outstanding.
   *
   * The card must key on ACTUAL completion, not on focusMode.
   */
  it("REGRESSION: stays visible when focusMode has cleared but steps remain (the Drive-connect disappearance)", () => {
    mockHook.mockReturnValue({
      // Exactly the reported state: planner step done (so focusMode false),
      // two steps still outstanding.
      roadmap: {
        ...roadmap,
        focusMode: false,
        done: 1,
        total: 3,
        pct: 33,
        nextStep: roadmap.steps[2],
      },
      loading: false,
      reload: vi.fn(),
    });

    // `compact` is what the real caller passes once focusMode clears.
    render(<CreatorOnboardingRoadmapCard compact />);

    expect(screen.getByText("Getting started")).toBeInTheDocument();
    // UPDATED 2026-09-04 — this used to assert "Connect your accounts", i.e.
    // that compact mode listed EVERY outstanding step. It does not any more:
    // owner, *"I don't want the onboarding thing to look kind of bloated"*, so
    // the dense placement names the CURRENT step and nothing else. The property
    // this case exists for is unchanged and is what is asserted: the card is
    // still on screen with work outstanding, instead of vanishing the moment
    // focusMode cleared.
    expect(screen.getByTestId("roadmap-compact-current")).toHaveTextContent(
      "Publish your first video",
    );
  });

  it("hides in compact mode when onboarding complete", () => {
    mockHook.mockReturnValue({
      roadmap: { ...roadmap, focusMode: false, done: 3, pct: 100, nextStep: null },
      loading: false,
      reload: vi.fn(),
    });
    const { container } = render(<CreatorOnboardingRoadmapCard compact />);
    expect(container.firstChild).toBeNull();
  });

  // 2026-07-22 dual-roadmap fix: a community member must keep seeing their
  // OWN roadmap alongside their community's, even once onboarding is done —
  // `alwaysShow` is how a pairing caller (CreatorWorkspaceHub) opts out of
  // the solo-creator self-hide above.
  it("stays visible in compact mode when onboarding complete AND alwaysShow is set (paired with another roadmap)", () => {
    mockHook.mockReturnValue({
      roadmap: { ...roadmap, focusMode: false, done: 3, pct: 100, nextStep: null },
      loading: false,
      reload: vi.fn(),
    });
    render(<CreatorOnboardingRoadmapCard compact alwaysShow />);
    expect(screen.getByText("Getting started")).toBeInTheDocument();
    expect(screen.getByText("You're all set: full dashboard unlocked.")).toBeInTheDocument();
  });


  const completed = {
    ...roadmap,
    steps: roadmap.steps.map((s) => ({ ...s, completed: true })),
    focusMode: false,
    done: 3,
    pct: 100,
    nextStep: null,
  };

  it("a finished roadmap on the permanent page (non-compact) still lists its steps", () => {
    mockHook.mockReturnValue({ roadmap: completed, loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard alwaysShow />);

    expect(screen.getByText("You're all set: full dashboard unlocked.")).toBeInTheDocument();
    expect(screen.getByText("Set up your deal")).toBeInTheDocument();
    expect(screen.getByText("Connect your accounts")).toBeInTheDocument();
    expect(screen.getByText("Publish your first video")).toBeInTheDocument();
  });

  it("...while the finished INLINE card stays a one-liner", () => {
    mockHook.mockReturnValue({ roadmap: completed, loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard compact alwaysShow />);

    expect(screen.getByText("You're all set: full dashboard unlocked.")).toBeInTheDocument();
    expect(screen.queryByText("Set up your deal")).toBeNull();
  });

  const withMedia = {
    ...roadmap,
    steps: roadmap.steps.map((s) =>
      s.id === "accounts"
        ? {
            ...s,
            media: [{
              lessonId: "lesson-1",
              title: "How to connect Instagram",
              videoUrl: "https://signed.example/web.mp4",
              durationSec: 154,
              pdfUrl: "https://signed.example/checklist.pdf",
              textContent: "Follow along.",
              links: [{ label: "Meta docs", url: "https://developers.facebook.com" }],
              resources: [
                {
                  id: "res-1",
                  kind: "PDF" as const,
                  title: "Brand kit",
                  url: null,
                  downloadUrl: "https://signed.example/kit.pdf",
                },
              ],
            }],
          }
        : s,
    ),
  };

  it("renders a step's lesson material back inside the open row", () => {
    /**
     * ⛳ MOVED 2026-09-05, BACK TO WHERE IT STARTED. For four hours this case
     * demanded a POSTER LINK to /roadmap/course and asserted the PDF, the notes
     * and the links were ABSENT from the row ("I was thinking htey click on the
     * video and it takes them to a page with course videos for how to use
     * ripple"). The owner reversed it the same day: *"cancel this course thing,
     * revert it to the video in the onbaridng"*, then, against a screenshot of
     * the poster row, *"revert the row"*. The course page is deleted, so the
     * material is on screen where the creator already is.
     *
     * ⚠️ ONE `<video>` PER LESSON, AND IT IS NOT THIS BLOCK'S. The row mounts
     * `CreatorStepVideo`, which mints the play URL per request and banks the
     * finish; `CreatorStepMediaBlock` sits beside it with `showVideo={false}`
     * so a second raw player cannot take a watch that counts for nothing. This
     * fixture carries `media` but no `videos`, so what is asserted here is the
     * MATERIAL half and the absence of any raw `<video>`. The PLAYER half — the
     * play request, the gate line, and the locked row that asks for no URL at
     * all — is pinned in CreatorRoadmapSequence.component.test.tsx, which mocks
     * fetch for it.
     */
    mockHook.mockReturnValue({
      roadmap: { ...withMedia, nextStep: withMedia.steps[1] },
      loading: false,
      reload: vi.fn(),
    });
    const { container } = render(<CreatorOnboardingRoadmapCard />);

    expect(screen.getByTestId("step-media-lesson-1")).toBeInTheDocument();
    expect(screen.getByText("Open the PDF")).toBeInTheDocument();
    expect(screen.getByText("Follow along.")).toBeInTheDocument();
    expect(screen.getByText("Meta docs")).toBeInTheDocument();
    expect(screen.getByText("Brand kit")).toBeInTheDocument();
    // ⛔ NOT `media.videoUrl` IN A RAW <video>. `showVideo={false}` is passed
    // beside the player on purpose — see the docblock above.
    expect(container.querySelectorAll("video")).toHaveLength(0);
  });

  it("keeps material off the dense inline card", () => {
    mockHook.mockReturnValue({
      roadmap: { ...withMedia, nextStep: withMedia.steps[1] },
      loading: false,
      reload: vi.fn(),
    });
    render(<CreatorOnboardingRoadmapCard compact />);
    expect(screen.queryByTestId("step-lessons-accounts")).toBeNull();
    expect(screen.queryByTestId("step-media-lesson-1")).toBeNull();
  });

  it("uses the booking link instead of Start when accounts is current in compact mode", () => {
    mockHook.mockReturnValue({
      roadmap: {
        ...roadmap,
        nextStep: roadmap.steps[1],
        partnerCallBookingUrl: "https://calendly.com/swello-ai/onboarding",
      },
      loading: false,
      reload: vi.fn(),
    });
    render(<CreatorOnboardingRoadmapCard compact />);
    const current = within(screen.getByTestId("roadmap-compact-current"));
    expect(current.getByRole("link", { name: "Book a call with Benson" })).toHaveAttribute(
      "href",
      "https://calendly.com/swello-ai/onboarding",
    );
    expect(current.queryByRole("link", { name: "Start" })).toBeNull();
  });

  it("a step whose material failed to resolve renders exactly as it does today", () => {
    const empty = {
      ...roadmap,
      steps: roadmap.steps.map((s) =>
        s.id === "accounts"
          ? {
              ...s,
              media: [{
                lessonId: "lesson-2",
                title: "Gone",
                videoUrl: null,
                durationSec: null,
                pdfUrl: null,
                textContent: null,
                links: [],
                resources: [],
              }],
            }
          : s,
      ),
    };
    mockHook.mockReturnValue({
      roadmap: { ...empty, nextStep: empty.steps[1] },
      loading: false,
      reload: vi.fn(),
    });
    const { container } = render(<CreatorOnboardingRoadmapCard />);

    expect(screen.queryByTestId("step-media-lesson-2")).toBeNull();
    expect(container.querySelector("video")).toBeNull();
    expect(screen.getByText("Connect your accounts")).toBeInTheDocument();
  });

  it("opens both credits videos despite earlier locked steps and keeps manual completion", () => {
    const credits = {
      id: "credits",
      title: "How boosted versus normal UGC deals and credits work",
      description: "Learn the boosted workflow.",
      href: "/pricing",
      completed: false,
      skipped: false,
      state: "locked" as const,
      canCheckOff: true,
      media: [
        {
          lessonId: "campaign-boosted-vs-normal",
          title: "Boosted vs normal posting, and UGC deals",
          videoUrl: null,
          durationSec: 120,
          pdfUrl: null,
          textContent: null,
          links: [],
          resources: [],
        },
        {
          lessonId: "credits",
          title: "How credits work",
          videoUrl: null,
          durationSec: 90,
          pdfUrl: null,
          textContent: null,
          links: [],
          resources: [],
        },
      ],
      videos: [
        { lessonId: "campaign-boosted-vs-normal", required: true, watchedAt: null, locked: false },
        { lessonId: "credits", required: true, watchedAt: null, locked: false },
      ],
    };
    mockHook.mockReturnValue({
      roadmap: {
        ...roadmap,
        steps: [
          credits,
          ...roadmap.steps,
        ],
        nextStep: credits,
        partnerCallBookingUrl: "https://cal.example/benson",
      },
      loading: false,
      reload: vi.fn(),
    });

    render(<CreatorOnboardingRoadmapCard />);

    const row = screen.getByTestId("onboarding-step-credits");
    expect(within(row).getByTestId("step-video-campaign-boosted-vs-normal")).toBeInTheDocument();
    expect(within(row).queryByTestId("step-lesson-locked-campaign-boosted-vs-normal")).toBeNull();
    expect(within(row).getByTestId("step-video-credits")).toBeInTheDocument();
    expect(within(row).queryByTestId("step-lesson-locked-credits")).toBeNull();
    expect(within(row).queryByRole("link", { name: "Book a call with Benson" })).toBeNull();
    expect(within(row).queryByRole("link", { name: "Start" })).toBeNull();
    expect(within(row).getByRole("button", { name: "Mark as completed" })).toBeInTheDocument();
    expect(screen.queryByTestId("onboarding-step-partner-call")).toBeNull();
    const callRow = screen.getByTestId("onboarding-step-accounts");
    fireEvent.click(within(callRow).getByRole("button", { name: "Connect your accounts" }));
    expect(within(callRow).getByRole("link", { name: "Book a call with Benson" })).toHaveAttribute(
      "href",
      "https://cal.example/benson",
    );
    expect(within(callRow).queryByRole("link", { name: "Start" })).toBeNull();
  });

  /**
   * INVERTED 2026-08-08. This case used to REQUIRE "Connect posting source" to
   * be present (the 2026-07-22 rename of "Connect Google Drive", PR #924). The
   * owner has since dropped Google Drive as an onboarding obligation, so the
   * assertion flips: NEITHER string may appear. The rename history is
   * preserved in the step-id tombstone in
   * lib/creator/onboarding-roadmap-shared.ts.
   *
   * This does NOT mean Drive is gone from the product — it is still reachable
   * from the Auto Poster's "Your accounts" button. It means it is not homework.
   */
  it("no longer nags about a posting source: neither 'Connect posting source' nor 'Connect Google Drive' appears", () => {
    mockHook.mockReturnValue({ roadmap, loading: false, reload: vi.fn() });
    const { container } = render(<CreatorOnboardingRoadmapCard />);
    expect(container.textContent).not.toContain("Connect posting source");
    expect(container.textContent).not.toContain("Connect Google Drive");
    expect(container.textContent).not.toContain("Google Drive");
  });

  /**
   * ⛳ 2026-09-05: each of these cases used to assert the SAME href twice — on
   * the row's own Start link, and on the "Continue: {title}" line under the
   * list. That line is gone (it repeated the open row's title one line below
   * it, pointing where the row's own link already pointed), so only the row's
   * link is left to assert. The property each case exists for — which href a
   * step's CTA carries — is untouched.
   */
  it("'Set up your deal' (the nextStep) CTA navigates PLAIN to /campaigns — the Campaigns TAB it used to spotlight is gone", () => {
    // The Auto Poster redesign cut the Campaigns tab (§4 — two tabs only) and
    // /campaigns went back to being its own route. There is no control on the
    // destination to flash, so this step joins "accounts" in navigating with
    // its plain step.href. The case is UPDATED, not deleted: silently losing
    // the CTA would look identical to silently losing the spotlight.
    mockHook.mockReturnValue({ roadmap, loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard />);
    expect(within(screen.getByTestId("onboarding-step-campaign")).getByRole("link", { name: "Start" })).toHaveAttribute(
      "href",
      "/campaigns",
    );
  });

  /**
   * INVERTED 2026-08-08. This case used to be "'Connect posting source' CTA
   * (as nextStep) spotlights the posting-source button on the Auto Poster" and
   * asserted `/posts/create?spotlight=connect-posting-source`. That was the
   * LAST entry in `SPOTLIGHT_TARGETS`; removing the drive step emptied the
   * map, so the property worth pinning is now the opposite one — no checklist
   * CTA smuggles a `?spotlight=` param any more.
   *
   * It is a real guard, not a tautology: re-adding any entry to
   * SPOTLIGHT_TARGETS for a step in this fixture turns it red.
   */
  it("NO checklist CTA carries a ?spotlight= param any more (SPOTLIGHT_TARGETS is empty)", () => {
    for (const step of roadmap.steps.filter((candidate) => candidate.id !== "accounts")) {
      mockHook.mockReturnValue({
        roadmap: { ...roadmap, nextStep: step },
        loading: false,
        reload: vi.fn(),
      });
      const { unmount } = render(<CreatorOnboardingRoadmapCard />);
      expect(within(screen.getByTestId(`onboarding-step-${step.id}`)).getByRole("link", { name: "Start" })).toHaveAttribute("href", step.href);
      expect(document.body.innerHTML).not.toContain("spotlight=");
      unmount();
    }
  });

  it("'Connect your accounts' uses booking instead of a duplicate Start CTA", () => {
    const accountsNext = {
      ...roadmap,
      nextStep: roadmap.steps[1], // accounts
      partnerCallBookingUrl: "https://calendly.com/swello-ai/onboarding",
    };
    mockHook.mockReturnValue({ roadmap: accountsNext, loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard />);
    const row = within(screen.getByTestId("onboarding-step-accounts"));
    expect(row.queryByRole("link", { name: "Start" })).toBeNull();
    expect(row.getByRole("link", { name: "Book a call with Benson" })).toHaveAttribute("href", accountsNext.partnerCallBookingUrl);
  });

  /**
   * REPLACEMENT FOR THE DELETED DRIVE STEP — the point of the whole change.
   *
   * Drive was how videos got IN. With the step gone, the roadmap must still
   * name a way in, and it must be the in-Ripple one. "Publish your first
   * video" now links to `/posts/create?tab=new`: the Auto Poster's DEFAULT
   * tab, whose first control is a full-width "Choose a video file" drop zone
   * backed by `POST /api/videos/presign` (a signed Supabase upload). A bare
   * "/posts/create" would work today only because "new" happens to be the
   * fallback tab; the explicit param is what makes it not depend on that.
   */
  it("the 'Publish your first video' CTA points at the in-Ripple uploader (?tab=new), which is what replaced Drive", () => {
    const publishNext = {
      ...roadmap,
      nextStep: roadmap.steps[2], // publish
    };
    mockHook.mockReturnValue({ roadmap: publishNext, loading: false, reload: vi.fn() });
    render(<CreatorOnboardingRoadmapCard />);
    expect(within(screen.getByTestId("onboarding-step-publish")).getByRole("link", { name: "Start" })).toHaveAttribute(
      "href",
      "/posts/create?tab=new",
    );
  });

  it("Discord Start begins the join, not /settings", () => {
    mockHook.mockReturnValue({
      roadmap: {
        ...roadmap,
        steps: [
          {
            id: "discord",
            title: "Join the Ripple Discord",
            description: "d",
            href: "/settings",
            completed: false,
            skipped: false,
          },
          ...roadmap.steps,
        ],
        nextStep: {
          id: "discord",
          title: "Join the Ripple Discord",
          description: "d",
          href: "/settings",
          completed: false,
          skipped: false,
        },
        discord: {
          allowed: false,
          reason: "not_linked",
          actionLabel: "Connect Discord",
          joinUrl: "https://discord.gg/ripple",
          userActionable: true,
        },
      },
      loading: false,
      reload: vi.fn(),
    });
    render(<CreatorOnboardingRoadmapCard />);
    // ⛳ 2026-09-05 — SAME PROPERTY, NEW PLACE. The join CTA used to be a
    // "Start" link in the row plus a duplicate under the list; owner, on a
    // /roadmap screenshot: *"There should be a 'Connect to Discord' button on
    // the Discord step. Why is it all the way at the bottom?"* So the panel is
    // the row's action now, and what is asserted is unchanged: the way into the
    // join is the link route, never /settings.
    const row = screen.getByTestId("onboarding-step-discord");
    const panel = within(row).getByTestId("discord-join-value-panel");
    const connect = within(panel).getByRole("link", { name: /Connect Discord/ });
    expect(connect).toHaveAttribute("href", "/api/oauth/discord/link");
    // And no second copy of it anywhere on the card.
    expect(screen.queryAllByTestId("discord-join-value-panel")).toHaveLength(1);
    expect(screen.queryByTestId("roadmap-discord-start")).toBeNull();
  });

  it("NOTHING renders below the list any more — no Discord panel, no 'Continue:' line", () => {
    // Owner: *"Why is it all the way at the bottom?"* Both blocks that used to
    // sit under the eight rows are gone, so the card ENDS with the list. That
    // is asserted structurally rather than by string, because a new bottom
    // block would slip past any single string this case could name.
    const discordStep = { id: "discord", title: "Join the Ripple Discord", description: "d", href: "/settings", completed: false, skipped: false };
    mockHook.mockReturnValue({
      roadmap: {
        ...roadmap,
        steps: [discordStep, ...roadmap.steps],
        nextStep: discordStep,
        discord: {
          allowed: false,
          reason: "not_linked",
          actionLabel: "Connect Discord",
          joinUrl: "https://discord.gg/ripple",
          userActionable: true,
        },
      },
      loading: false,
      reload: vi.fn(),
    });
    const { container } = render(<CreatorOnboardingRoadmapCard />);
    const card = container.firstElementChild!;
    expect(card.lastElementChild?.tagName).toBe("UL");
    // And the one Discord panel there is sits INSIDE the list, in its row.
    const panel = container.querySelector("#discord-join-value-panel")!;
    expect(card.lastElementChild!.contains(panel)).toBe(true);
    expect(container.textContent).not.toContain("Continue:");
  });

  it("the fixture case still works: with NO gate the row keeps a plain Start link", () => {
    // `roadmap.discord` is absent on a harness fixture and on a stale client.
    // An absent gate claims nothing, so the panel does not render — and the row
    // must not be left with no way forward.
    mockHook.mockReturnValue({
      roadmap: {
        ...roadmap,
        steps: [
          { id: "discord", title: "Join the Ripple Discord", description: "d", href: "/settings", completed: false, skipped: false },
          ...roadmap.steps,
        ],
        nextStep: { id: "discord", title: "Join the Ripple Discord", description: "d", href: "/settings", completed: false, skipped: false },
      },
      loading: false,
      reload: vi.fn(),
    });
    render(<CreatorOnboardingRoadmapCard />);
    expect(screen.queryByTestId("discord-join-value-panel")).toBeNull();
    expect(screen.getByTestId("roadmap-discord-start")).toBeInTheDocument();
  });

});
