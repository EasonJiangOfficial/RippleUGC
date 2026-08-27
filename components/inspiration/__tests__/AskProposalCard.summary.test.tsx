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
 *   4. THE STAGE ROW AND ITS "ALREADY POSTED" WARNING ARE BACK (2026-08-26).
 *      They were dropped because the write path carried no phase, under a
 *      pair-or-neither guard that promised to fail "the DAY the write path
 *      grows a phase again". That day arrived: the catch-up merge restored
 *      `creativePhase` on the confirm door's body and V2's `phaseRow` helper
 *      with it, the guard failed as designed, and the row and the sentence came
 *      back TOGETHER, as it required. The guard at the bottom now stands the
 *      other way round and pins the pair from the other side.
 *   5. THE CARD SENDS THE STAGE IT SHOWS. The row would be a lie in the
 *      opposite direction if the card printed "Posted" over a confirm body that
 *      carries no phase, so the body is asserted here, not just the pixels.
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

describe("the stage row, and the warning the write path DOES honour", () => {
  it("names the stage the rows land in, for an ordinary proposal", async () => {
    // No phase served. `worker/inspiration-ask.ts` still never sets one, so
    // this is today's common case, and the column default is what the door
    // will write.
    fetchMock.mockResolvedValue(json(200, proposal(null)));
    render(<AskProposalCard proposalId="p1" />);

    const row = await screen.findByTestId("ask-proposal-phase");
    expect(row.textContent).toBe("Not started");
    // ⛳ AND NO WARNING. The consequence sentence is gated to POSTED alone: a
    // warning shown beside every stage is a warning nobody reads by the third
    // time. This negative is non-vacuous — the sibling case below renders the
    // very same testid from the very same card.
    expect(screen.queryByTestId("ask-proposal-phase-consequence")).toBeNull();
  });

  it("warns, in one sentence above the button, that a POSTED batch cannot be undone", async () => {
    fetchMock.mockResolvedValue(
      json(200, { ...proposal(null), phase: "POSTED" }),
    );
    render(<AskProposalCard proposalId="p1" />);

    expect((await screen.findByTestId("ask-proposal-phase")).textContent).toBe(
      "Posted",
    );
    const note = screen.getByTestId("ask-proposal-phase-consequence");
    // The PROPERTY, not two strings matching: the creator is told BOTH that
    // Ripple will not post these, AND that it is irreversible. Either half
    // alone leaves them able to press without knowing what they lose.
    expect(note.textContent).toMatch(/will not post them for you/i);
    expect(note.textContent).toMatch(/cannot be undone/i);
    // ABOVE THE BUTTON and never behind a toggle, and announced as a note
    // rather than left as a quiet grey line.
    expect(note.getAttribute("role")).toBe("note");
    const confirmBtn = screen.getByTestId("ask-proposal-confirm");
    expect(
      note.compareDocumentPosition(confirmBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("SENDS the stage it shows, so the warning describes the press", async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        String(url).includes("/api/posts/batch-plan")
          ? json(200, { outcomes: [] })
          : json(200, { ...proposal(null), phase: "POSTED" }),
      ),
    );
    render(<AskProposalCard proposalId="p1" />);

    await screen.findByTestId("ask-proposal-phase");
    await userEvent.click(screen.getByTestId("ask-proposal-confirm"));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) =>
        String(c[0]).includes("/api/posts/batch-plan"),
      );
      expect(call).toBeTruthy();
      // ⛔ The row is read off `data.phase` and so is this. A card that printed
      // "Posted" over a body carrying no phase would be the SAME lie the 08-26
      // ruling refused, merely inverted: the door would mint NOT_STARTED.
      expect(JSON.parse(String(call![1]!.body)).creativePhase).toBe("POSTED");
    });
  });

  /**
   * ⛳ THE PAIR-OR-NEITHER GUARD, NOW STANDING THE OTHER WAY ROUND.
   *
   * It used to pin that the confirm door minted ONE literal phase, and promised
   * to fail the day that changed so the row and its sentence would come back
   * together. That day was 2026-08-26 and they did. It now pins the write path
   * the restored row depends on, so the row cannot outlive it: if the door ever
   * stops taking a phase, or `phaseRow` goes, this fails and points at the row
   * and the sentence that must go WITH it.
   */
  it("the confirm door takes a phase and resolves it through phaseRow, which is what the row describes", () => {
    const route = readFileSync(
      join(process.cwd(), "app/api/posts/batch-plan/route.ts"),
      "utf8",
    );
    // A phase reaches the door from its BODY.
    expect(route).toMatch(/creativePhase:\s*z\./);
    // …and `phaseRow` — V2's helper — is what turns POSTED into
    // `status: "PUBLISHED"`, which is the permanence the sentence promises.
    expect(route).toContain("phaseRow");
    expect(route).toMatch(/status:\s*creativePhase === "POSTED" \? "PUBLISHED"/);
  });
});
