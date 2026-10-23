// @vitest-environment jsdom
/**
 * MemberRoadmapProgressCard — leader toggle (#1324).
 *
 * A leader may check and uncheck any published step. The control is the
 * status icon (aria-label Mark complete / Mark incomplete). View-as
 * (readOnly) drops the button. The POST body is { completed }.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

import { MemberRoadmapProgressCard } from "@/components/community/MemberRoadmapProgressCard";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

function baseStep(over: Record<string, unknown> = {}) {
  return {
    id: "step-1",
    kind: "TODO",
    title: "Post your first video",
    week: 1,
    weekTitle: null,
    status: "due",
    startDate: null,
    dueDate: "2026-07-01T00:00:00.000Z",
    completedAt: null,
    ...over,
  };
}

function mockProgress(steps: ReturnType<typeof baseStep>[]) {
  const done = steps.filter((s) => s.completedAt).length;
  fetchMock.mockResolvedValueOnce({
    ok: true,
    json: () =>
      Promise.resolve({
        progress: {
          memberName: "Alice",
          title: "Onboarding",
          steps,
          total: steps.length,
          done,
          overdue: 0,
          pct: steps.length ? Math.round((done / steps.length) * 100) : 0,
        },
      }),
  });
}

const apiPrefix = "/api/community/creators";

const checkBody = (completed: boolean) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ completed }),
});

describe("MemberRoadmapProgressCard — leader toggle", () => {
  it("renders a working Mark complete control for a plain step", async () => {
    mockProgress([baseStep()]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);

    const button = await screen.findByRole("button", { name: /mark complete/i });
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ completed: true }) });
    mockProgress([baseStep({ completedAt: "2026-07-16T12:00:00.000Z" })]);

    fireEvent.click(button);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/community/creators/m-1/roadmap/steps/step-1/check",
        checkBody(true),
      ),
    );
    expect(await screen.findByText(/done jul 16/i)).toBeInTheDocument();
  });

  it("lets a leader complete a LESSON step", async () => {
    mockProgress([baseStep({ kind: "LESSON", lessonsTotal: 2, lessonsFinished: 1 })]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);

    expect(await screen.findByRole("button", { name: /mark complete/i })).toBeInTheDocument();
  });

  it("lets a leader complete a step with an unanswered required field", async () => {
    mockProgress([
      baseStep({ fields: [{ id: "f1", label: "Portfolio URL", required: true, value: null }] }),
    ]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);

    expect(await screen.findByRole("button", { name: /mark complete/i })).toBeInTheDocument();
  });

  it("uncheck sends completed: false", async () => {
    mockProgress([baseStep({ completedAt: "2026-07-16T12:00:00.000Z" })]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);

    const button = await screen.findByRole("button", { name: /mark incomplete/i });
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ completed: false }) });
    mockProgress([baseStep()]);

    fireEvent.click(button);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/community/creators/m-1/roadmap/steps/step-1/check",
        checkBody(false),
      ),
    );
  });

  it("readOnly (View as) drops the toggle even on an actionable step", async () => {
    mockProgress([baseStep()]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} readOnly embedded />);

    await screen.findByText("Post your first video");
    expect(screen.queryByRole("button", { name: /mark complete/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /mark incomplete/i })).not.toBeInTheDocument();
  });

  it("still renders the leader toggle for a step in a FOLDED week", async () => {
    // Folding is presentation only: the control stays mounted inside <details>.
    const day = 86_400_000;
    mockProgress([
      baseStep({ id: "past", week: 1, dueDate: new Date(Date.now() - 9 * day).toISOString() }),
      baseStep({ id: "now", week: 2, title: "This week", dueDate: new Date(Date.now() + 2 * day).toISOString() }),
    ]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);
    await screen.findByText("This week");
    const folded = screen.getByTestId("roadmap-week-1") as HTMLDetailsElement;
    expect(folded.open).toBe(false);
    expect(folded.querySelector('button[aria-label="Mark complete"]')).not.toBeNull();
  });

  it("uses the BRAND route family when mounted with the brand apiPrefix", async () => {
    mockProgress([baseStep()]);
    render(
      <MemberRoadmapProgressCard memberId="m-1" apiPrefix="/api/brand/creators" embedded />,
    );
    const button = await screen.findByRole("button", { name: /mark complete/i });
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ completed: true }) });
    mockProgress([baseStep({ completedAt: "2026-07-16T12:00:00.000Z" })]);

    fireEvent.click(button);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/brand/creators/m-1/roadmap/steps/step-1/check",
        checkBody(true),
      ),
    );
  });
});

/**
 * 2026-10-23 compact pass: the step list only. The week holding today is open,
 * every other week is folded, and the roadmap's progress figure (x/y, %) is
 * gone — its one home is the creator page's identity "now" line.
 */
describe("MemberRoadmapProgressCard — compact step list", () => {
  const day = 86_400_000;
  const at = (offsetDays: number) => new Date(Date.now() + offsetDays * day).toISOString();

  function threeWeeks() {
    return [
      // Week 1 is behind us and has an overdue step.
      baseStep({ id: "w1a", week: 1, weekTitle: "Setup", title: "Set up accounts", status: "overdue", dueDate: at(-10) }),
      baseStep({ id: "w1b", week: 1, weekTitle: "Setup", title: "Warm up", status: "done", dueDate: at(-9), completedAt: at(-9) }),
      // Week 2 holds today: its deadline is still ahead.
      baseStep({ id: "w2a", week: 2, title: "Post first video", status: "upcoming", dueDate: at(2) }),
      // Week 3 is ahead.
      baseStep({ id: "w3a", week: 3, title: "Post daily", status: "upcoming", dueDate: at(9) }),
    ];
  }

  it("opens the week holding today and folds every other week", async () => {
    mockProgress(threeWeeks());
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);
    await screen.findByText("Post first video");

    const w1 = screen.getByTestId("roadmap-week-1") as HTMLDetailsElement;
    const w2 = screen.getByTestId("roadmap-week-2") as HTMLDetailsElement;
    const w3 = screen.getByTestId("roadmap-week-3") as HTMLDetailsElement;
    expect(w2.open).toBe(true);
    expect(w1.open).toBe(false);
    expect(w3.open).toBe(false);
  });

  it("flags a folded week that holds an overdue step", async () => {
    mockProgress(threeWeeks());
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);
    await screen.findByText("Post first video");
    const w1 = screen.getByTestId("roadmap-week-1");
    expect(w1.querySelector("summary")!.textContent).toContain("Has overdue steps");
    expect(
      screen.getByTestId("roadmap-week-3").querySelector("summary")!.textContent,
    ).not.toContain("overdue");
  });

  it("opens the LAST week once every deadline has passed", async () => {
    mockProgress([
      baseStep({ id: "a", week: 1, dueDate: at(-20) }),
      baseStep({ id: "b", week: 2, title: "Last one", dueDate: at(-5) }),
    ]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);
    await screen.findByText("Last one");
    expect((screen.getByTestId("roadmap-week-1") as HTMLDetailsElement).open).toBe(false);
    expect((screen.getByTestId("roadmap-week-2") as HTMLDetailsElement).open).toBe(true);
  });

  it("shows no x/y or % progress figure (its one home is the identity line)", async () => {
    mockProgress(threeWeeks());
    const { container } = render(
      <MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />,
    );
    await screen.findByText("Post first video");
    expect(container.textContent).not.toMatch(/\d+\s*\/\s*\d+\s*done/i);
    expect(container.textContent).not.toMatch(/\d+%/);
    // The progress bar went with the percentage.
    expect(container.querySelector('[style*="width"]')).toBeNull();
  });

  it("labels lessons and modules in words, not emoji", async () => {
    mockProgress([
      baseStep({ id: "l", kind: "LESSON", title: "Watch the hooks lesson" }),
      baseStep({ id: "m", kind: "MODULE", title: "Finish module 2" }),
    ]);
    const { container } = render(
      <MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />,
    );
    await screen.findByText("Watch the hooks lesson");
    expect(container.textContent).toContain("Lesson ·");
    expect(container.textContent).toContain("Module ·");
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
