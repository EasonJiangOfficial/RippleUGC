// @vitest-environment jsdom
/**
 * MemberRoadmapProgressCard — the leader's per-member roadmap pane, including
 * the "Mark done" check-off added 2026-08-15 (owner: "on the team side I
 * should be able to check off items on my end for my creators aswell").
 *
 * Client-side gating MIRRORS the server's refusals in
 * lib/community/roadmap-leader-check.ts — a leader must never see a button
 * that's guaranteed to 409/400. Covers: actionable steps get a working
 * button; LESSON / lesson-gated / required-field steps get a reason instead;
 * `readOnly` (View as) drops the control entirely; the URL hits the right
 * org's route family (`apiPrefix`-scoped, like every other member-ops pane).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));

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
    completedByUserId: null,
    completedByName: null,
    lessonsTotal: 0,
    lessonsFinished: 0,
    fields: [],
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

describe("MemberRoadmapProgressCard — leader check-off", () => {
  it("renders a working 'Mark done' button for a plain actionable step", async () => {
    mockProgress([baseStep()]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);

    const button = await screen.findByRole("button", { name: /mark done/i });
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ completed: true }) });
    mockProgress([baseStep({ completedAt: "2026-07-16T12:00:00.000Z" })]);

    fireEvent.click(button);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/community/creators/m-1/roadmap/steps/step-1/check",
        { method: "POST" },
      ),
    );
    // Reloads and shows the new completed state.
    expect(await screen.findByText(/done jul 16/i)).toBeInTheDocument();
  });

  it("gives a reason instead of a button for a LESSON step (derived completion)", async () => {
    mockProgress([baseStep({ kind: "LESSON", lessonsTotal: 2, lessonsFinished: 1 })]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);

    await screen.findByText(/completes automatically/i);
    expect(screen.queryByRole("button", { name: /mark done/i })).not.toBeInTheDocument();
  });

  it("gives a reason instead of a button for a TODO step with an unfinished lesson prerequisite (#79)", async () => {
    mockProgress([baseStep({ lessonsTotal: 2, lessonsFinished: 1 })]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);

    await screen.findByText(/waiting on the member/i);
    expect(screen.queryByRole("button", { name: /mark done/i })).not.toBeInTheDocument();
  });

  it("gives a reason instead of a button for a step with an unanswered required field", async () => {
    mockProgress([
      baseStep({ fields: [{ id: "f1", label: "Portfolio URL", required: true, value: null }] }),
    ]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);

    await screen.findByText(/needs info only the member/i);
    expect(screen.queryByRole("button", { name: /mark done/i })).not.toBeInTheDocument();
  });

  it("still allows the button when a required field is already answered", async () => {
    mockProgress([
      baseStep({ fields: [{ id: "f1", label: "Portfolio URL", required: true, value: "https://x.com" }] }),
    ]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);
    expect(await screen.findByRole("button", { name: /mark done/i })).toBeInTheDocument();
  });

  it("shows who completed a step when a leader did it, and nothing extra when the member did", async () => {
    // Noon UTC (not midnight) so the locale-formatted date is stable across
    // every timezone this suite might run in.
    mockProgress([
      baseStep({
        id: "s-leader",
        completedAt: "2026-07-16T12:00:00.000Z",
        completedByUserId: "leader-1",
        completedByName: "Coach Sam",
      }),
      baseStep({ id: "s-self", completedAt: "2026-07-10T12:00:00.000Z" }),
    ]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);

    expect(await screen.findByText(/done jul 16 by coach sam/i)).toBeInTheDocument();
    expect(screen.getByText(/done jul 10/i)).toBeInTheDocument();
    expect(screen.queryByText(/done jul 10 by/i)).not.toBeInTheDocument();
  });

  it("readOnly (View as) drops the 'Mark done' control even on an actionable step", async () => {
    mockProgress([baseStep()]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} readOnly embedded />);

    await screen.findByText("Post your first video");
    expect(screen.queryByRole("button", { name: /mark done/i })).not.toBeInTheDocument();
  });

  it("surfaces the server's refusal via toast and leaves the step unchanged on failure", async () => {
    mockProgress([baseStep()]);
    render(<MemberRoadmapProgressCard memberId="m-1" apiPrefix={apiPrefix} embedded />);
    const button = await screen.findByRole("button", { name: /mark done/i });

    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: () => Promise.resolve({ error: "The member hasn't finished every linked lesson yet." }),
    });
    fireEvent.click(button);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("The member hasn't finished every linked lesson yet."),
    );
  });

  it("uses the BRAND route family when mounted with the brand apiPrefix", async () => {
    mockProgress([baseStep()]);
    render(
      <MemberRoadmapProgressCard memberId="m-1" apiPrefix="/api/brand/creators" embedded />,
    );
    const button = await screen.findByRole("button", { name: /mark done/i });
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ completed: true }) });
    mockProgress([baseStep({ completedAt: "2026-07-16T00:00:00.000Z" })]);

    fireEvent.click(button);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/brand/creators/m-1/roadmap/steps/step-1/check",
        { method: "POST" },
      ),
    );
  });
});
