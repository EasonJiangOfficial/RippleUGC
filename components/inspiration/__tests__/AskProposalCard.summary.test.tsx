// @vitest-environment jsdom
/**
 * AskProposalCard — THE SUMMARY BLOCK, restored from V2 on 2026-08-26 after the
 * catch-up merge took production's simpler layout wholesale.
 *
 * What is pinned:
 *
 *   1. THE CARD NAMES THE DEAL, NEVER SHOWS ITS ID. A confirm card that prints
 *      a cuid has asked the creator a question instead of answering one.
 *   2. A DEAL THE PANEL CANNOT NAME IS SAID PLAINLY. The map is built from a
 *      fetch that can still be in flight, or can miss; the fallback tells the
 *      creator a deal IS involved without inventing which.
 *   3. THE SCHEDULE ROW IS THE SPAN OF THE INSTANTS THE PRESS SENDS, and it
 *      follows the tick boxes — un-ticking the last row must move the end of
 *      the span, or the summary is describing a batch nobody is confirming.
 *   4. ⛔ THERE IS NO STAGE ROW, AND NO "ALREADY POSTED" WARNING. V2 had both.
 *      Restoring the sentence without the write path behind it would promise a
 *      permanence main does not implement — see the guard at the bottom, which
 *      fails the DAY the write path grows a phase again, so the row and its
 *      sentence come back together or not at all.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { AskProposalCard } from "@/components/inspiration/AskProposalCard";

const ITEMS = [
  {
    ref: "p1:0",
    scheduledAt: "2026-08-23T13:00:00.000Z",
    referenceType: "TREND_VIDEO" as const,
    referenceId: "v1",
    handle: "alice",
    thumbnailUrl: null,
    postUrl: null,
    postedAt: null,
    hasScript: true,
  },
  {
    ref: "p1:1",
    scheduledAt: "2026-08-25T13:00:00.000Z",
    referenceType: "TREND_VIDEO" as const,
    referenceId: "v2",
    handle: "bob",
    thumbnailUrl: null,
    postUrl: null,
    postedAt: null,
    hasScript: false,
  },
];

function proposal(campaignId: string | null) {
  return {
    status: "pending" as const,
    proposalId: "p1",
    createdAt: "2026-08-22T12:00:00.000Z",
    campaignId,
    batchRunId: "run-1",
    items: ITEMS,
    blocked: null,
  };
}

const fetchMock = vi.fn();

function json(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the UGC deal row", () => {
  it("names the deal from the map the panel already holds", async () => {
    fetchMock.mockResolvedValue(json(200, proposal("camp-1")));
    render(
      <AskProposalCard
        proposalId="p1"
        campaignNames={{ "camp-1": "Phrasly" }}
      />,
    );

    const row = await screen.findByTestId("ask-proposal-campaign");
    expect(row.textContent).toBe("Phrasly");
  });

  it("degrades to readable text for a deal it cannot name, and never prints the id", async () => {
    fetchMock.mockResolvedValue(json(200, proposal("cmp_unknown_9f3a")));
    const { container } = render(
      <AskProposalCard proposalId="p1" campaignNames={{ "camp-1": "Phrasly" }} />,
    );

    const row = await screen.findByTestId("ask-proposal-campaign");
    expect(row.textContent).toBe("One of your UGC deals");
    // The whole card, not just the row: an id leaking anywhere on a confirm
    // surface is the bug this asserts against.
    expect(container.textContent ?? "").not.toContain("cmp_unknown_9f3a");
  });

  it("says so when the rows are tied to no deal at all", async () => {
    fetchMock.mockResolvedValue(json(200, proposal(null)));
    render(<AskProposalCard proposalId="p1" />);

    const row = await screen.findByTestId("ask-proposal-campaign");
    expect(row.textContent).toBe("Not tied to a UGC deal");
  });

  it("does not guess a name when the panel passed no map at all", async () => {
    fetchMock.mockResolvedValue(json(200, proposal("camp-1")));
    render(<AskProposalCard proposalId="p1" />);

    const row = await screen.findByTestId("ask-proposal-campaign");
    expect(row.textContent).toBe("One of your UGC deals");
  });
});

describe("the schedule row", () => {
  it("shows the span of the instants the press will send", async () => {
    fetchMock.mockResolvedValue(json(200, proposal(null)));
    render(<AskProposalCard proposalId="p1" />);

    const row = await screen.findByTestId("ask-proposal-schedule");
    expect(row.textContent).toMatch(/Aug 23/);
    expect(row.textContent).toMatch(/Aug 25/);
  });

  it("follows the tick boxes — un-ticking the last row shortens the span", async () => {
    fetchMock.mockResolvedValue(json(200, proposal(null)));
    render(<AskProposalCard proposalId="p1" />);

    await screen.findByTestId("ask-proposal-schedule");
    const boxes = screen.getAllByRole("checkbox");
    await userEvent.click(boxes[1]!);

    await waitFor(() => {
      const row = screen.getByTestId("ask-proposal-schedule");
      expect(row.textContent).toMatch(/Aug 23/);
      expect(row.textContent).not.toMatch(/Aug 25/);
    });
  });

  it("says no rows are selected rather than printing an empty span", async () => {
    fetchMock.mockResolvedValue(json(200, proposal(null)));
    render(<AskProposalCard proposalId="p1" />);

    await screen.findByTestId("ask-proposal-schedule");
    for (const box of screen.getAllByRole("checkbox")) {
      await userEvent.click(box);
    }

    await waitFor(() => {
      expect(screen.getByTestId("ask-proposal-schedule").textContent).toBe(
        "No rows selected",
      );
    });
  });
});

describe("⛔ no stage row, and no warning the write path does not honour", () => {
  it("renders no stage row and no 'already posted' sentence, even when the read door serves a phase", async () => {
    // A blob carrying `phase: "POSTED"` is representable — the field still
    // exists on `AskAddProposal` — so the card is fed the worst case.
    fetchMock.mockResolvedValue(
      json(200, { ...proposal(null), phase: "POSTED" }),
    );
    const { container } = render(<AskProposalCard proposalId="p1" />);

    await screen.findByTestId("ask-proposal-summary");
    expect(screen.queryByTestId("ask-proposal-phase")).toBeNull();
    expect(
      screen.queryByTestId("ask-proposal-phase-consequence"),
    ).toBeNull();
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/already posted/i);
    expect(text).not.toMatch(/cannot be undone/i);
    expect(text).not.toMatch(/\bstage\b/i);
  });

  /**
   * ⛳ THE PAIR-OR-NEITHER GUARD. The Stage row was dropped because NOTHING on
   * main carries a per-row phase to the planner: the confirm door mints one
   * literal value. The day someone gives that door a phase, this test fails and
   * points them at the row and the sentence that must come back with it —
   * rather than the row quietly staying missing for another merge.
   */
  it("the confirm door still mints ONE literal phase, which is why there is nothing to show", () => {
    const route = readFileSync(
      join(process.cwd(), "app/api/posts/batch-plan/route.ts"),
      "utf8",
    );
    expect(route).toContain('creativePhase: "NOT_STARTED"');
    // No phase reaches the door from its body. `phaseRow` — V2's helper that
    // made POSTED mint `status: "PUBLISHED"` and made it permanent — is not
    // here either. If either changes, restore the Stage row AND
    // `phaseConsequence` (V2's wording is in the card's docblock).
    expect(route).not.toMatch(/creativePhase:\s*z\./);
    expect(route).not.toContain("phaseRow");
  });
});
