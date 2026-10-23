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
