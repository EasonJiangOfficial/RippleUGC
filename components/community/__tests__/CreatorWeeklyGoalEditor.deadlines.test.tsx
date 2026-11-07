// @vitest-environment jsdom
/**
 * The coach's Weekly goals pane with /goal deadlines (owner 2026-11-07:
 * "allow me to set when the deadline of the goal is"):
 *   · a goal that SPANS the week shows, including one carried over from last
 *     week; a goal that ended before this week does not;
 *   · open goals sort most urgent first (deadline, then newer week, then
 *     title), done goals last — the order the student sees;
 *   · every row says "Due <weekday, month day>" in UTC.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import { CreatorWeeklyGoalEditor } from "@/components/community/CreatorWeeklyGoalEditor";

// Wed 2026-11-11 15:00Z: this week starts Mon 2026-11-09.
const NOW = new Date("2026-11-11T15:00:00.000Z");

function goal(id: string, title: string, weekStartDate: string, dueDate: string, completedAt: string | null = null) {
  return {
    id,
    title,
    description: null,
    weekStartDate: `${weekStartDate}T00:00:00.000Z`,
    dueDate: `${dueDate}T00:00:00.000Z`,
    completedAt,
    status: completedAt ? "done" : dueDate < "2026-11-11" ? "overdue" : dueDate === "2026-11-11" ? "due" : "upcoming",
    completedByUserId: null,
    completedByName: null,
  };
}

// Deliberately in the server's compareGoals order (newer week first), which
// is NOT the order the pane must show.
const GOALS = [
  goal("weekly", "Hit 10k views on one video", "2026-11-09", "2026-11-15"),
  goal("long", "Post 3 videos a day", "2026-11-09", "2026-11-20"),
  goal("tie-b", "B tie on Sunday", "2026-11-09", "2026-11-15"),
  goal("carried", "Reply to every comment", "2026-11-02", "2026-11-12"),
  goal("done", "Film 5 new hooks", "2026-11-09", "2026-11-15", "2026-11-10T09:00:00.000Z"),
  goal("old", "Ended last week", "2026-11-02", "2026-11-08"),
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ goals: GOALS }), { status: 200 })),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("CreatorWeeklyGoalEditor with deadlines", () => {
  it("lists goals that span the week, most urgent first, done last", async () => {
    render(<CreatorWeeklyGoalEditor memberId="m1" apiPrefix="/api/community/creators" orgLabel="community" readOnly />);
    await waitFor(() => expect(screen.getByText("Reply to every comment")).toBeTruthy());

    const titles = screen
      .getAllByRole("listitem")
      .map((li) => li.querySelector("p")?.textContent ?? "");
    expect(titles).toEqual([
      "Reply to every comment", // carried over, due Thu Nov 12
      "B tie on Sunday", // due Sun Nov 15, title tie-break
      "Hit 10k views on one video", // due Sun Nov 15
      "Post 3 videos a day", // due Fri Nov 20
      "Film 5 new hooks", // done
    ]);
    expect(screen.queryByText("Ended last week")).toBeNull();
  });

  it("shows each open goal's deadline in UTC", async () => {
    render(<CreatorWeeklyGoalEditor memberId="m1" apiPrefix="/api/community/creators" orgLabel="community" readOnly />);
    await waitFor(() => expect(screen.getByText("Due Fri, Nov 20")).toBeTruthy());
    expect(screen.getByText("Due Thu, Nov 12")).toBeTruthy();
    expect(screen.getAllByText("Due Sun, Nov 15")).toHaveLength(2);
  });
});
