/**
 * Creator onboarding roadmap media — leftover edges.
 *
 * No media stays absent. A bad type never stores. Creator mediaUrl is not a
 * community-member field (members collect TEXT/NUMBER/URL/PHONE/EMAIL).
 *
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { CreatorOnboardingRoadmapCard } from "@/components/creator/CreatorOnboardingRoadmapCard";
import {
  ROADMAP_FIELD_TYPES,
  roadmapStepFieldDefSchema,
} from "@/lib/community/roadmap-step-fields";
import {
  isSafeRoadmapMediaUrl,
  parseCreatorRoadmapOverrides,
} from "@/lib/creator/onboarding-roadmap-overrides";
import {
  buildCreatorOnboardingRoadmap,
  type CreatorOnboardingSignals,
} from "@/lib/creator/onboarding-roadmap-shared";

vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: vi.fn(),
}));

vi.mock("@/components/community/RoadmapJourneyTrack", () => ({
  RoadmapJourneyTrack: () => <div data-testid="journey-track" />,
}));

import { useCreatorOnboardingRoadmap } from "@/components/creator/useCreatorOnboardingRoadmap";

const mockHook = useCreatorOnboardingRoadmap as unknown as ReturnType<typeof vi.fn>;

const newCreator: CreatorOnboardingSignals = {
  campaignCount: 0,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
  // ⛳ FALSE SINCE 2026-09-04, and it is the fixture that changed, not the rule.
  // The card is a SEQUENTIAL accordion now: only the CURRENT row is open, and a
  // locked row renders nothing (owner: *"The video should be gated sequentially
  // to make sure that they can't watch ahead."*). With Discord configured, the
  // join step is first and current, which makes `campaign` — the step every case
  // below hangs its mediaUrl on — a LOCKED row with nothing to render. Turning
  // the join check off is how this deployment says "there is no Discord here",
  // which skips the step entirely and puts the creator on `campaign`.
  discordJoinConfigured: false,
  partnerCallRequired: true,
};

function cardRoadmap(mediaUrl?: string) {
  const built = buildCreatorOnboardingRoadmap(
    newCreator,
    "FREE",
    mediaUrl
      ? parseCreatorRoadmapOverrides({
          steps: { campaign: { mediaUrl } },
        })
      : undefined,
  );
  return {
    ...built,
    nextStep: built.steps.find((s) => s.id === "campaign") ?? built.nextStep,
  };
}

describe("no media", () => {
  it("an untouched creator step has no mediaUrl", () => {
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE");
    for (const step of r.steps) {
      expect(step.mediaUrl).toBeUndefined();
    }
  });

  it("an empty or missing mediaUrl is a reset, not stored copy", () => {
    const parsed = parseCreatorRoadmapOverrides({
      steps: { campaign: { mediaUrl: "   ", title: "Renamed" } },
    });
    expect(parsed.steps?.campaign).toEqual({ title: "Renamed" });
    expect(parsed.steps?.campaign?.mediaUrl).toBeUndefined();
  });

  it("the full-page card renders no media node when the step has none", () => {
    mockHook.mockReturnValue({
      roadmap: cardRoadmap(),
      loading: false,
      reload: vi.fn(),
    });
    render(<CreatorOnboardingRoadmapCard />);
    expect(screen.queryByTestId("roadmap-step-media")).toBeNull();
  });
});

describe("bad type", () => {
  it("refuses javascript, data, in-app paths, and non-http schemes", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:video/mp4,AAAA",
      "/uploads/how.mp4",
      "//cdn.example.com/how.mp4",
      "ftp://cdn.example.com/how.mp4",
      "file:///tmp/how.mp4",
      "",
      "   ",
      7,
      null,
    ]) {
      expect(isSafeRoadmapMediaUrl(bad)).toBe(false);
    }
  });

  it("drops a bad mediaUrl so the creator step stays media-less", () => {
    const parsed = parseCreatorRoadmapOverrides({
      steps: {
        campaign: { mediaUrl: "javascript:alert(1)" },
        publish: { mediaUrl: "data:text/html,x" },
        accounts: { mediaUrl: "/local.mp4" },
      },
    });
    expect(parsed.steps).toBeUndefined();

    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", parsed);
    expect(r.steps.find((s) => s.id === "campaign")!.mediaUrl).toBeUndefined();
    expect(r.steps.find((s) => s.id === "publish")!.mediaUrl).toBeUndefined();
  });

  it("keeps only a safe http(s) URL", () => {
    expect(isSafeRoadmapMediaUrl("https://cdn.example.com/how.mp4")).toBe(true);
    expect(isSafeRoadmapMediaUrl("http://cdn.example.com/guide.pdf")).toBe(true);

    const parsed = parseCreatorRoadmapOverrides({
      steps: { campaign: { mediaUrl: "https://cdn.example.com/how.mp4" } },
    });
    const r = buildCreatorOnboardingRoadmap(newCreator, "FREE", parsed);
    expect(r.steps.find((s) => s.id === "campaign")!.mediaUrl).toBe(
      "https://cdn.example.com/how.mp4",
    );
  });

  it("STILL renders nothing in the row — the legacy URL is stored, never played there", () => {
    // ⛔ INVERTED 2026-09-05, AND THE INVERSION SURVIVED THE REVERT. This case
    // used to assert the row rendered `<video data-testid="roadmap-step-media">`
    // for an .mp4 and an `<a>` for anything else.
    //
    // The row DOES carry a player again (owner: *"cancel this course thing,
    // revert it to the video in the onbaridng"*, then *"revert the row"*), and
    // that player is `CreatorStepVideo` — it mints a signed URL per request and
    // banks the finish. The legacy `mediaUrl` rendered a RAW `<video>` off a
    // stored link, which plays and counts for nothing, so it is still not what
    // a row renders. The two are not the same thing wearing a different name.
    //
    // ⚠️ THE FIELD IS NOT DELETED, and the case above this one still proves it:
    // a saved URL is still parsed and still kept, so nothing an admin stored
    // disappears — and the admin panel can still REMOVE one. What changed is
    // only where a creator meets it.
    for (const url of ["https://cdn.example.com/how.mp4", "https://docs.example.com/brief.pdf"]) {
      mockHook.mockReturnValue({
        roadmap: cardRoadmap(url),
        loading: false,
        reload: vi.fn(),
      });
      const { unmount } = render(<CreatorOnboardingRoadmapCard />);
      expect(screen.queryByTestId("roadmap-step-media"), url).toBeNull();
      expect(document.querySelector("video"), url).toBeNull();
      unmount();
    }
  });
});

describe("member vs creator", () => {
  it("a community member field cannot be a media kind", () => {
    expect(ROADMAP_FIELD_TYPES).toEqual(["TEXT", "NUMBER", "URL", "PHONE", "EMAIL"]);
    expect(ROADMAP_FIELD_TYPES).not.toContain("VIDEO");
    expect(ROADMAP_FIELD_TYPES).not.toContain("IMAGE");
    expect(ROADMAP_FIELD_TYPES).not.toContain("FILE");

    const bad = roadmapStepFieldDefSchema.safeParse({
      label: "Watch this",
      type: "VIDEO",
    });
    expect(bad.success).toBe(false);
  });

  it("creator mediaUrl is instructional http(s), not a member form answer", () => {
    const creator = buildCreatorOnboardingRoadmap(newCreator, "FREE", {
      steps: { campaign: { mediaUrl: "https://cdn.example.com/how.mp4" } },
    });
    const campaign = creator.steps.find((s) => s.id === "campaign")!;
    expect(campaign.mediaUrl).toBe("https://cdn.example.com/how.mp4");
    expect(campaign).not.toHaveProperty("fields");
    expect(campaign).not.toHaveProperty("orgResources");
  });

  it("neither the compact chrome NOR the full page plays anything in a row", () => {
    // ⛳ THE SECOND HALF OF THIS CASE INVERTED 2026-09-05 (see the note in
    // "bad type" above). It read `expect(getByTestId("roadmap-step-media"))
    // .toBeInTheDocument()` for the full page. A roadmap row is now posters
    // only, in every placement, so the two halves agree instead of differing.
    mockHook.mockReturnValue({
      roadmap: cardRoadmap("https://cdn.example.com/how.mp4"),
      loading: false,
      reload: vi.fn(),
    });
    const { rerender } = render(<CreatorOnboardingRoadmapCard compact />);
    expect(screen.queryByTestId("roadmap-step-media")).toBeNull();

    rerender(<CreatorOnboardingRoadmapCard />);
    expect(screen.queryByTestId("roadmap-step-media")).toBeNull();
    expect(document.querySelector("video")).toBeNull();
  });
});
