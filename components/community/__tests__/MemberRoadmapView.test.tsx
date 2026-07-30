// @vitest-environment jsdom
/**
 * MemberRoadmapView · multi-lesson LESSON steps (owner 2026-07-24).
 *
 * The frozen contract (Executor A) replaced the singular `step.lesson` with
 * `lessons: StepLesson[]` + `lessonsTotal`/`lessonsFinished`, and completion
 * is now an explicit member click (Finish, in the Course tab) on EVERY
 * linked lesson — never auto-completed from watch progress. This suite pins:
 *
 *   - exactly ONE linked lesson → the whole row deep-links to it (unchanged
 *     behavior from the old singular-lesson contract).
 *   - MORE THAN ONE → the row itself is not a single deep-link; each lesson
 *     in the per-lesson checklist is its own deep-link + its own checkmark.
 *   - partial progress ("2 of 3 lessons") tracks `lessonsFinished`/
 *     `lessonsTotal`, and the step only shows as done (`completedAt` set)
 *     once the server reports all of them finished.
 *   - the D5 "no-strand" rule: a LESSON step whose linked-lesson set is
 *     EMPTY (`lessonsTotal === 0`) is manually checkable exactly like a TODO
 *     — `toggle()` must not early-return for it.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemberRoadmapView } from "../MemberRoadmapView";

const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  usePathname: () => "/community-view/c1",
}));

vi.mock("../RoadmapJourneyTrack", () => ({
  RoadmapJourneyTrack: () => <div data-testid="journey-track" />,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  pushMock.mockClear();
});

interface StepOverrides {
  id?: string;
  title?: string;
  kind?: "LESSON" | "TODO" | "MODULE";
  completedAt?: string | null;
  lessons?: Array<{
    id: string;
    title: string;
    moduleId?: string;
    hasVideo?: boolean;
    hasPdf?: boolean;
    hasText?: boolean;
    thumbnailUrl?: string | null;
    finished?: boolean;
  }>;
  lessonsTotal?: number;
  lessonsFinished?: number;
  fields?: unknown[];
  orgResources?: Array<{
    id: string;
    kind: "IMAGE" | "PDF" | "VIDEO" | "LINK";
    title: string;
    url: string | null;
    downloadUrl: string | null;
  }>;
}

function lessonStep(overrides: StepOverrides = {}) {
  const lessons = (overrides.lessons ?? []).map((l) => ({
    moduleId: "mod-1",
    hasVideo: false,
    hasPdf: false,
    hasText: true,
    thumbnailUrl: null,
    finished: false,
    ...l,
  }));
  return {
    id: overrides.id ?? "step-1",
    kind: overrides.kind ?? ("LESSON" as const),
    title: overrides.title ?? "Watch onboarding",
    description: null,
    week: 1,
    sortOrder: 0,
    weekTitle: null,
    startDayOffset: null,
    dueDayOffset: 2,
    startDate: null,
    dueDate: "2026-08-01T00:00:00.000Z",
    completedAt: overrides.completedAt ?? null,
    status: "upcoming" as const,
    lessons,
    lessonsTotal: overrides.lessonsTotal ?? lessons.length,
    lessonsFinished: overrides.lessonsFinished ?? lessons.filter((l) => l.finished).length,
    module: null,
    fields: (overrides.fields ?? []) as never[],
    orgResources: overrides.orgResources ?? [],
  };
}

function stubFetchWithSteps(steps: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).includes("/api/community/member/roadmap")) {
        return { ok: true, json: async () => ({ roadmap: { title: "Onboarding", steps } }) };
      }
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch,
  );
}

describe("MemberRoadmapView · multi-lesson steps", () => {
  it("exactly one linked lesson: the whole row deep-links to it", async () => {
    stubFetchWithSteps([
      lessonStep({ lessons: [{ id: "lesson-a", title: "Intro video" }] }),
    ]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());

    // The <li> itself carries role="button" when exactly one lesson is linked.
    const listItem = screen.getByText("Watch onboarding").closest("li")!;
    expect(listItem).toHaveAttribute("role", "button");
    fireEvent.click(listItem);
    expect(pushMock).toHaveBeenCalledWith("/community-view/c1?tab=course&lesson=lesson-a");
  });

  it("more than one linked lesson: the row itself does NOT deep-link; each lesson does", async () => {
    stubFetchWithSteps([
      lessonStep({
        lessons: [
          { id: "lesson-a", title: "Part one" },
          { id: "lesson-b", title: "Part two" },
        ],
      }),
    ]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());

    const listItem = screen.getByText("Watch onboarding").closest("li")!;
    expect(listItem).not.toHaveAttribute("role", "button");

    // Clicking the row background does nothing.
    fireEvent.click(listItem);
    expect(pushMock).not.toHaveBeenCalled();

    // Clicking an individual lesson deep-links to THAT lesson.
    fireEvent.click(screen.getByText("Part two"));
    expect(pushMock).toHaveBeenCalledWith("/community-view/c1?tab=course&lesson=lesson-b");
  });

  it("shows 0 of 3, then 2 of 3, and only reads as done once all 3 are finished", async () => {
    const threeLessons = [
      { id: "l1", title: "One", finished: false },
      { id: "l2", title: "Two", finished: false },
      { id: "l3", title: "Three", finished: false },
    ];

    // 0 of 3 — nothing finished, step not complete.
    stubFetchWithSteps([lessonStep({ lessons: threeLessons, completedAt: null })]);
    const { unmount } = render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("0 of 3 lessons")).toBeInTheDocument());
    unmount();
    cleanup();

    // 2 of 3 — two finished, step STILL not complete (server hasn't set completedAt).
    stubFetchWithSteps([
      lessonStep({
        lessons: [
          { id: "l1", title: "One", finished: true },
          { id: "l2", title: "Two", finished: true },
          { id: "l3", title: "Three", finished: false },
        ],
        lessonsFinished: 2,
        completedAt: null,
      }),
    ]);
    const render2 = render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("2 of 3 lessons")).toBeInTheDocument());
    // Not shown as done — the checkbox glyph is the outlined Circle, not the
    // filled CheckCircle2 (queried via the step's completion aria-label).
    expect(screen.getByLabelText("Mark complete")).toBeInTheDocument();
    render2.unmount();
    cleanup();

    // 3 of 3 AND completedAt set by the server → reads as done.
    stubFetchWithSteps([
      lessonStep({
        lessons: [
          { id: "l1", title: "One", finished: true },
          { id: "l2", title: "Two", finished: true },
          { id: "l3", title: "Three", finished: true },
        ],
        lessonsFinished: 3,
        completedAt: "2026-07-24T00:00:00.000Z",
      }),
    ]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("3 of 3 lessons")).toBeInTheDocument());
    expect(screen.getByLabelText("Mark incomplete")).toBeInTheDocument();
  });

  it("a LESSON step with zero linked lessons is manually checkable (D5 no-strand rule)", async () => {
    stubFetchWithSteps([lessonStep({ lessons: [], lessonsTotal: 0, lessonsFinished: 0 })]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());

    const checkbox = screen.getByLabelText("Mark complete");
    expect(checkbox).not.toBeDisabled();

    const fetchSpy = vi.fn(async (url: string) => {
      if (String(url).includes("/check")) return { ok: true, json: async () => ({ completed: true }) };
      if (String(url).includes("/api/community/member/roadmap")) {
        return {
          ok: true,
          json: async () => ({
            roadmap: {
              title: "Onboarding",
              steps: [lessonStep({ lessons: [], lessonsTotal: 0, completedAt: "2026-07-24T00:00:00.000Z" })],
            },
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);

    fireEvent.click(checkbox);
    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining("/check"),
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("a LESSON step WITH linked lessons stays auto-completed — clicking the checkbox does not toggle it", async () => {
    stubFetchWithSteps([
      lessonStep({ lessons: [{ id: "l1", title: "One", finished: false }], lessonsTotal: 1 }),
    ]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());

    const checkbox = screen.getByLabelText("Mark complete");
    expect(checkbox).toBeDisabled();

    const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);
    fireEvent.click(checkbox);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("hint text: singular for 1 lesson, plural for N, none for the no-strand (0) case", async () => {
    stubFetchWithSteps([lessonStep({ lessons: [{ id: "l1", title: "One" }] })]);
    const { unmount } = render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText(/🎬 Watch lesson/)).toBeInTheDocument());
    unmount();
    cleanup();

    stubFetchWithSteps([
      lessonStep({ lessons: [{ id: "l1", title: "One" }, { id: "l2", title: "Two" }] }),
    ]);
    const render2 = render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText(/🎬 Watch every linked lesson/)).toBeInTheDocument());
    render2.unmount();
    cleanup();

    stubFetchWithSteps([lessonStep({ lessons: [], lessonsTotal: 0 })]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());
    expect(screen.queryByText(/🎬/)).not.toBeInTheDocument();
  });
});

/**
 * #79: TODO/MODULE steps that link lessons — a manual-completion PREREQUISITE,
 * never the completion trigger (the asymmetry vs. the LESSON suite above). The
 * checkbox must be DISABLED with a visible reason while any linked lesson is
 * outstanding, and clicking it (or the fields-submit button) must never fire a
 * request that's guaranteed to 409. Finishing the last lesson must NEVER flip
 * `completedAt` on its own — the member still has to tick the step themselves.
 */
describe("MemberRoadmapView · TODO/MODULE steps with linked lessons (#79)", () => {
  it("disables the checkbox with a visible reason while a linked lesson is unfinished, on a TODO step", async () => {
    stubFetchWithSteps([
      lessonStep({
        kind: "TODO",
        lessons: [
          { id: "l1", title: "One", finished: true },
          { id: "l2", title: "Two", finished: false },
        ],
        lessonsFinished: 1,
      }),
    ]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());

    expect(screen.getByText("1 of 2 lessons")).toBeInTheDocument();
    expect(
      screen.getByText("Finish every linked lesson before you can check this off."),
    ).toBeInTheDocument();

    const checkbox = screen.getByLabelText(
      "Finish every linked lesson before you can check this off.",
    );
    expect(checkbox).toBeDisabled();

    const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);
    fireEvent.click(checkbox);
    expect(fetchSpy).not.toHaveBeenCalled(); // never fires a request guaranteed to 409
  });

  it("enables the checkbox once every linked lesson is finished, on a TODO step — and a click actually calls /check", async () => {
    stubFetchWithSteps([
      lessonStep({
        kind: "TODO",
        lessons: [
          { id: "l1", title: "One", finished: true },
          { id: "l2", title: "Two", finished: true },
        ],
        lessonsFinished: 2,
      }),
    ]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());

    const checkbox = screen.getByLabelText("Mark complete");
    expect(checkbox).not.toBeDisabled();
    expect(
      screen.queryByText("Finish every linked lesson before you can check this off."),
    ).not.toBeInTheDocument();

    const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);
    fireEvent.click(checkbox);
    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining("/check"),
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  // THE anti-regression test for the crux: finishing the last linked lesson
  // must NOT auto-complete a TODO step — only a LESSON step derives
  // completion this way. The server never sends completedAt for this case
  // (recomputeStepsForAllMembers stays LESSON-scoped); this pins the CLIENT
  // side of that contract — it must render the step as still-incomplete-but-
  // now-checkable, never as already done.
  it("finishing the last linked lesson does NOT auto-complete a TODO step — it becomes checkABLE, not checkED", async () => {
    stubFetchWithSteps([
      lessonStep({
        kind: "TODO",
        lessons: [{ id: "l1", title: "One", finished: true }],
        lessonsFinished: 1,
        completedAt: null, // the server never sets this from finishing lessons alone
      }),
    ]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());

    expect(screen.getByText("1 of 1 lesson")).toBeInTheDocument();
    // Enabled (not gated — nothing outstanding) but NOT auto-ticked.
    const checkbox = screen.getByLabelText("Mark complete");
    expect(checkbox).not.toBeDisabled();
    expect(screen.queryByLabelText("Mark incomplete")).not.toBeInTheDocument();
  });

  it("also gates a MODULE step's own linked lessons the same way", async () => {
    stubFetchWithSteps([
      lessonStep({
        kind: "MODULE",
        lessons: [{ id: "l1", title: "One", finished: false }],
        lessonsFinished: 0,
      }),
    ]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());

    expect(
      screen.getByLabelText("Finish every linked lesson before you can check this off."),
    ).toBeDisabled();
  });

  it("a TODO step with NO linked lessons is completely unaffected by the gate", async () => {
    stubFetchWithSteps([lessonStep({ kind: "TODO", lessons: [], lessonsTotal: 0 })]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());

    expect(screen.getByLabelText("Mark complete")).not.toBeDisabled();
    expect(screen.queryByText(/of.*lesson/)).not.toBeInTheDocument();
  });

  // A TODO/MODULE step's linked lessons render as a checklist (not the LESSON
  // single-thumbnail shortcut) even with exactly ONE linked lesson, so there's
  // always a way to click through to it.
  it("a TODO step with exactly ONE linked lesson still renders the per-lesson checklist (not the LESSON single-thumbnail shortcut)", async () => {
    stubFetchWithSteps([
      lessonStep({
        kind: "TODO",
        lessons: [{ id: "l1", title: "Solo prerequisite", finished: false }],
      }),
    ]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());

    // The row itself is not a deep-link (unlike the LESSON single-lesson case).
    const listItem = screen.getByText("Watch onboarding").closest("li")!;
    expect(listItem).not.toHaveAttribute("role", "button");

    // But the lesson is still reachable via its own checklist entry.
    const lessonButton = screen.getByText("Solo prerequisite");
    fireEvent.click(lessonButton);
    expect(pushMock).toHaveBeenCalledWith("/community-view/c1?tab=course&lesson=l1");
  });

  it("disables the fields-submit button too while a linked lesson is outstanding", async () => {
    stubFetchWithSteps([
      lessonStep({
        kind: "TODO",
        lessons: [{ id: "l1", title: "One", finished: false }],
        fields: [{ id: "f1", label: "Portfolio URL", type: "URL", required: true, value: null }],
      }),
    ]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());

    const submitButton = screen.getByText("Finish linked lessons first");
    expect(submitButton).toBeDisabled();
  });
});

/**
 * Regression coverage for the agent-worktree fixes to the roadmap step's
 * attached "Library resources" — before this round they were unlabelled,
 * indistinguishable-from-body-copy links (a requirements gap, not polish: it
 * wasn't clear they were openable at all). A review found that making this
 * block stop rendering entirely leaves the rest of the suite green, so these
 * assertions pin the heading, per-kind label, and the unavailable signal, and
 * bring the roadmap to parity with the course view's treatment.
 */
describe("MemberRoadmapView · attached Library resources (#1166 follow-up)", () => {
  it("renders the Library resources heading + a per-kind label for every attachment, and flags a signing failure as Unavailable", async () => {
    stubFetchWithSteps([
      lessonStep({
        kind: "TODO",
        orgResources: [
          {
            id: "r-pdf",
            kind: "PDF",
            title: "Brand guidelines v4.pdf",
            url: null,
            downloadUrl: "https://example.invalid/signed/r-pdf",
          },
          {
            id: "r-link",
            kind: "LINK",
            title: "Style guide (Notion)",
            url: "https://www.notion.so/rippleugc/style-guide",
            downloadUrl: null,
          },
          {
            id: "r-unsigned",
            kind: "VIDEO",
            title: "Archived cut (link expired).mov",
            url: null,
            downloadUrl: null,
          },
        ],
      }),
    ]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());

    // Parity with the course view: a heading, not three bare links wedged
    // between the description and the due date.
    expect(screen.getByText("Library resources")).toBeTruthy();

    // A distinct kind label per row (fix 3 — no more generic bare links).
    // Only the two OPENABLE rows carry a kind chip ("PDF", "LINK") — the
    // signing-failure row's trailing chip is "Unavailable" instead (asserted
    // below), not a redundant kind label; the icon still conveys its kind.
    const kindLabels = screen.getAllByText(/^(IMAGE|PDF|VIDEO|LINK)$/);
    expect(kindLabels.length).toBe(2);

    // Fix 4 — a signing failure (`downloadUrl: null`, non-LINK kind) must
    // surface an explicit "Unavailable" signal, not degrade to a plain
    // caption-looking span with no explanation.
    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(screen.getByText("Archived cut (link expired).mov").closest("a")).toBeNull();

    // A LINK-kind resource still uses its own `url`, not `downloadUrl`.
    const linkAnchor = screen.getByText("Style guide (Notion)").closest("a");
    expect(linkAnchor).toHaveAttribute("href", "https://www.notion.so/rippleugc/style-guide");
  });

  it("renders no Library resources section for a step with no attachments", async () => {
    stubFetchWithSteps([lessonStep({ kind: "TODO", orgResources: [] })]);
    render(<MemberRoadmapView communityId="c1" />);
    await waitFor(() => expect(screen.getByText("Watch onboarding")).toBeInTheDocument());

    expect(screen.queryByText("Library resources")).toBeNull();
  });
});
