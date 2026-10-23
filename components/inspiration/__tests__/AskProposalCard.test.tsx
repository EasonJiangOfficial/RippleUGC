// @vitest-environment jsdom
/**
 * AskProposalCard — the confirm door, from the creator's side.
 *
 * What is pinned:
 *
 *   1. NOTHING IS WRITTEN UNTIL CONFIRM. Rendering the card performs exactly
 *      one request, and it is the GET.
 *   2. THE CREATOR SEES WHAT THEY ARE ABOUT TO GET — the row count, the dates,
 *      and the reference video on each row — BEFORE they press.
 *   3. CONFIRMING TWICE MAKES ONE SET OF ROWS. Both presses carry the SAME
 *      server-minted `batchRunId`, which is the `BatchOperation` identity the
 *      write door claims under a unique index.
 *   4. AN EXPIRED PROPOSAL REFUSES AND WRITES NOTHING, and says so in a way
 *      that offers the re-ask.
 *   5. A REFUSAL FROM THE GATE IS SHOWN BEFORE THE BUTTON, as ONE message, and
 *      the button cannot be pressed.
 *   6. THERE IS NO COST COPY. V2's card said "0 credits now"; there is no
 *      charge on main and no vocabulary for one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { AskProposalCard } from "@/components/inspiration/AskProposalCard";

const PROPOSAL = {
  status: "pending" as const,
  proposalId: "p1",
  createdAt: "2026-08-22T12:00:00.000Z",
  campaignId: null,
  batchRunId: "run-fixed-123",
  items: [
    {
      ref: "p1:0",
      scheduledAt: "2026-08-23T13:00:00.000Z",
      referenceType: "TREND_VIDEO" as const,
      referenceId: "v1",
      handle: "alice",
      thumbnailUrl: null,
      postUrl: "https://tiktok.com/1",
      postedAt: null,
      hasScript: true,
    },
    {
      ref: "p1:1",
      scheduledAt: "2026-08-24T13:00:00.000Z",
      referenceType: "PUBLIC_CREATOR_VIDEO" as const,
      referenceId: "v2",
      handle: "bob",
      thumbnailUrl: null,
      postUrl: "https://tiktok.com/2",
      postedAt: null,
      hasScript: false,
    },
  ],
  blocked: null as string | null,
};

const fetchMock = vi.fn();

function json(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** Every request this component made, as `METHOD url`. */
function requests(): string[] {
  return fetchMock.mock.calls.map(
    (c) => `${(c[1] as { method?: string })?.method ?? "GET"} ${c[0] as string}`,
  );
}

/** The parsed body of the Nth batch-plan POST (1-based). */
function batchPlanBody(n = 1): Record<string, unknown> {
  const calls = fetchMock.mock.calls.filter(
    (c) => c[0] === "/api/posts/batch-plan",
  );
  return JSON.parse((calls[n - 1]![1] as { body: string }).body);
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("nothing is written until Confirm", () => {
  it("renders from ONE read and makes no other request", async () => {
    fetchMock.mockResolvedValue(json(200, PROPOSAL));
    render(<AskProposalCard proposalId="p1" />);

    await screen.findByRole("button", { name: /add 2 to planner/i });
    expect(requests()).toEqual(["GET /api/inspiration/ask/proposal/p1"]);
  });

  it("shows the count, each date and each reference video before the press", async () => {
    fetchMock.mockResolvedValue(json(200, PROPOSAL));
    const { container } = render(<AskProposalCard proposalId="p1" />);

    expect(
      await screen.findByText(/add 2 rows to your planner/i),
    ).toBeTruthy();
    expect(screen.getByText(/@?alice/i)).toBeTruthy();
    expect(screen.getByText(/@?bob/i)).toBeTruthy();
    // The instants came from the server already computed, so the dates on the
    // card are the dates the press sends.
    //
    // ⛳ SCOPED TO THE ROW LIST, not the whole card, since the summary block
    // above it also spans these two dates (`ask-proposal-schedule`). Scoping
    // makes the assertion say what it always meant: EACH ROW carries its own
    // date, not merely that the date appears somewhere on the card.
    const rows = within(container.querySelector("ul")!);
    expect(rows.getByText(/Aug 23/)).toBeTruthy();
    expect(rows.getByText(/Aug 24/)).toBeTruthy();
    expect(screen.getByText(/nothing is added until you press/i)).toBeTruthy();
  });

  it("says nothing about cost, credits, or a balance", async () => {
    fetchMock.mockResolvedValue(json(200, PROPOSAL));
    const { container } = render(<AskProposalCard proposalId="p1" />);
    await screen.findByRole("button", { name: /add 2 to planner/i });
    expect(container.textContent ?? "").not.toMatch(
      /credit|cost|charge|balance|free/i,
    );
  });
});

/**
 * ⛳ THE CARD IS WHAT THEY ACT ON, so it has to show what they are acting on.
 *
 * When retrieval fell back (lib/inspiration/ask-fallback.ts), some rows are
 * from the creator's own deal and some are from a wider scope — sometimes from
 * a different niche entirely, as material to ADAPT. The chat answer says so;
 * without this chip the confirm card showed seven identical rows and the
 * distinction vanished at exactly the moment the creator commits to it.
 */
describe("per-row provenance when retrieval fell back", () => {
  it("renders each row's rung, and nothing when the row has none", async () => {
    fetchMock.mockResolvedValue(
      json(200, {
        ...PROPOSAL,
        items: [
          { ...PROPOSAL.items[0], rungLabel: "Phrasly deal · this week" },
          {
            ...PROPOSAL.items[1],
            rungLabel: "adapted from other niches · the last 30 days",
          },
        ],
      }),
    );
    render(<AskProposalCard proposalId="p1" />);

    expect(
      await screen.findByText("Phrasly deal · this week"),
    ).toBeTruthy();
    expect(
      screen.getByText("adapted from other niches · the last 30 days"),
    ).toBeTruthy();
  });

  it("shows NO chip at all when the tightest scope answered on its own", async () => {
    // The common case. A chip on every row would be noise that teaches people
    // to ignore the chip on the rows where it means something.
    fetchMock.mockResolvedValue(json(200, PROPOSAL));
    const { container } = render(<AskProposalCard proposalId="p1" />);

    await screen.findByRole("button", { name: /add 2 to planner/i });
    expect(container.textContent ?? "").not.toMatch(/ · /);
  });
});

describe("confirming", () => {
  function mockConfirmFlow() {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/inspiration/ask/proposal/p1") return json(200, PROPOSAL);
      if (url === "/api/posts/batch-plan") {
        const body = JSON.parse(init!.body as string);
        return json(201, {
          outcomes: body.items.map((i: { ref: string }, n: number) => ({
            ref: i.ref,
            status: "planned",
            postId: `post-${n}`,
          })),
        });
      }
      return json(200, { id: url });
    });
  }

  it("sends the rows to POST /api/posts/batch-plan with the SERVER'S batchRunId", async () => {
    mockConfirmFlow();
    render(<AskProposalCard proposalId="p1" />);
    await userEvent.click(
      await screen.findByRole("button", { name: /add 2 to planner/i }),
    );
    await screen.findByText(/added 2 rows to your planner/i);

    const body = batchPlanBody(1);
    // ⛳ NOT a client-minted id. This is the value the read door served.
    expect(body.batchRunId).toBe("run-fixed-123");
    expect(body.items).toEqual([
      { ref: "p1:0", scheduledAt: "2026-08-23T13:00:00.000Z" },
      { ref: "p1:1", scheduledAt: "2026-08-24T13:00:00.000Z" },
    ]);
  });

  it("tells the open planner to show the new rows without a page reload", async () => {
    const spy = vi.fn();
    window.addEventListener("ripple:planner-refresh", spy);
    mockConfirmFlow();
    render(<AskProposalCard proposalId="p1" />);
    await userEvent.click(
      await screen.findByRole("button", { name: /add 2 to planner/i }),
    );
    await screen.findByText(/added 2 rows to your planner/i);
    expect(spy).toHaveBeenCalled();
    window.removeEventListener("ripple:planner-refresh", spy);
  });

  it("attaches each reference video AFTER its row exists, through the planner's own door", async () => {
    mockConfirmFlow();
    render(<AskProposalCard proposalId="p1" />);
    await userEvent.click(
      await screen.findByRole("button", { name: /add 2 to planner/i }),
    );
    await screen.findByText(/added 2 rows to your planner/i);

    expect(requests()).toEqual([
      "GET /api/inspiration/ask/proposal/p1",
      "POST /api/posts/batch-plan",
      "PATCH /api/posts/post-0/reference-video",
      "PATCH /api/posts/post-1/reference-video",
    ]);
    const patch = fetchMock.mock.calls.find(
      (c) => c[0] === "/api/posts/post-0/reference-video",
    )!;
    expect(JSON.parse((patch[1] as { body: string }).body)).toEqual({
      type: "TREND_VIDEO",
      referenceVideoId: "v1",
    });
  });

  it("a reference that will not attach still leaves a usable row, and SAYS SO", async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/inspiration/ask/proposal/p1") return json(200, PROPOSAL);
      if (url === "/api/posts/batch-plan") {
        const body = JSON.parse(init!.body as string);
        return json(201, {
          outcomes: body.items.map((i: { ref: string }, n: number) => ({
            ref: i.ref,
            status: "planned",
            postId: `post-${n}`,
          })),
        });
      }
      if (url === "/api/posts/post-1/reference-video") {
        return json(404, { error: "Reference video not found" });
      }
      return json(200, {});
    });
    render(<AskProposalCard proposalId="p1" />);
    await userEvent.click(
      await screen.findByRole("button", { name: /add 2 to planner/i }),
    );
    expect(await screen.findByText(/added 2 rows to your planner/i)).toBeTruthy();
    expect(
      screen.getByText(/1 row could not get the reference video attached/i),
    ).toBeTruthy();
  });

  it("TWO PRESSES SEND ONE IDENTITY, so the write door replays instead of duplicating", async () => {
    mockConfirmFlow();
    const { unmount } = render(<AskProposalCard proposalId="p1" />);
    await userEvent.click(
      await screen.findByRole("button", { name: /add 2 to planner/i }),
    );
    await screen.findByText(/added 2 rows to your planner/i);
    unmount();

    // A second tab, a reload, or a retry after a dropped response: the SAME
    // proposal is read again and confirmed again.
    render(<AskProposalCard proposalId="p1" />);
    await userEvent.click(
      await screen.findByRole("button", { name: /add 2 to planner/i }),
    );
    await screen.findAllByText(/added 2 rows to your planner/i);

    const first = batchPlanBody(1);
    const second = batchPlanBody(2);
    expect(second.batchRunId).toBe(first.batchRunId);
    expect(second.items).toEqual(first.items);
    // `(userId, flow, batchRunId, ref)` is identical, so the route's unique
    // index answers the second press with the ORIGINAL rows. One set, not two.
  });

  it("renders the write door's refusal VERBATIM, as one message", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/inspiration/ask/proposal/p1") return json(200, PROPOSAL);
      return json(409, {
        error:
          "You can post 1 more video today and this batch has 2. Take out 1, or plan the rest tomorrow.",
        reason: "DAILY_POST_CAP",
        shortfallPosts: 1,
      });
    });
    render(<AskProposalCard proposalId="p1" />);
    await userEvent.click(
      await screen.findByRole("button", { name: /add 2 to planner/i }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "You can post 1 more video today and this batch has 2. Take out 1, or plan the rest tomorrow.",
    );
    // ONE message. Never one per row.
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    // No reference video was attached, because no row was created.
    expect(requests().some((r) => r.includes("reference-video"))).toBe(false);
  });
});

describe("a gate refusal is shown BEFORE the press", () => {
  it("renders the gate's sentence and disables Confirm", async () => {
    const blocked =
      "You have used all of today's posts, and this batch has 2. Plan them tomorrow.";
    fetchMock.mockResolvedValue(json(200, { ...PROPOSAL, blocked }));
    render(<AskProposalCard proposalId="p1" />);

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      blocked,
    );
    const button = await screen.findByRole("button", {
      name: /add 2 to planner/i,
    });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("a disabled Confirm writes nothing when clicked anyway", async () => {
    fetchMock.mockResolvedValue(
      json(200, { ...PROPOSAL, blocked: "No room today." }),
    );
    render(<AskProposalCard proposalId="p1" />);
    const button = await screen.findByRole("button", {
      name: /add 2 to planner/i,
    });
    await userEvent.click(button);
    await waitFor(() =>
      expect(requests()).toEqual(["GET /api/inspiration/ask/proposal/p1"]),
    );
  });
});

describe("an expired proposal", () => {
  it("refuses, writes nothing, and offers the re-ask", async () => {
    fetchMock.mockResolvedValue(
      json(410, {
        status: "expired",
        error:
          "This suggestion has expired, so nothing was added. Ask again and I will put a fresh one together.",
      }),
    );
    render(<AskProposalCard proposalId="p1" />);

    expect(await screen.findByText(/has expired, so nothing was added/i)).toBeTruthy();
    expect(screen.getByText(/ask again/i)).toBeTruthy();
    // ⛔ No confirm button at all — an expired proposal must never be able to
    // write stale rows against a planner that has moved on.
    expect(screen.queryByRole("button")).toBeNull();
    expect(requests()).toEqual(["GET /api/inspiration/ask/proposal/p1"]);
  });

  it("an unreadable read door is treated the same way, not as a live card", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    render(<AskProposalCard proposalId="p1" />);
    expect(await screen.findByText(/nothing was added/i)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

/**
 * ⛳ THE ADD CARD IS ALSO A CONTROL. "Get rid of some" is something a creator
 * does to the card before pressing, not only something the agent proposes: the
 * list arrives ticked, and unticking a row simply omits it from the press.
 * These are pinned separately from the removal card because they change what
 * the WRITE DOOR is sent.
 */
describe("per-row tick boxes on the add card", () => {
  async function renderCard(proposal = PROPOSAL) {
    fetchMock.mockResolvedValueOnce(json(200, proposal));
    render(<AskProposalCard proposalId="p1" />);
    await screen.findByRole("button", { name: /Add \d+ to planner/ });
  }

  it("every row starts ticked, and the button counts them", async () => {
    await renderCard();
    for (const box of screen.getAllByRole("checkbox")) {
      expect((box as HTMLInputElement).checked).toBe(true);
    }
    expect(screen.getByRole("button", { name: "Add 2 to planner" })).toBeTruthy();
  });

  it("an UNTICKED row is absent from the batch-plan body and gets no reference attach", async () => {
    await renderCard();
    await userEvent.click(screen.getAllByRole("checkbox")[1]!);
    fetchMock.mockResolvedValueOnce(
      json(200, {
        outcomes: [{ ref: "p1:0", status: "planned", postId: "new-1" }],
      }),
    );
    fetchMock.mockResolvedValueOnce(json(200, {}));
    await userEvent.click(screen.getByRole("button", { name: "Add 1 to planner" }));
    await screen.findByRole("status");

    const items = batchPlanBody().items as Array<{ ref: string }>;
    expect(items.map((i) => i.ref)).toEqual(["p1:0"]);
    // The unticked row's reference video is never attached either.
    expect(requests()).not.toContain("PATCH /api/posts/new-2/reference-video");
  });

  it("unticking EVERYTHING disables Confirm, and no write is attempted", async () => {
    await renderCard();
    for (const box of screen.getAllByRole("checkbox")) {
      await userEvent.click(box);
    }
    const button = screen.getByRole("button", { name: "Add 0 to planner" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(button);
    expect(requests()).toEqual(["GET /api/inspiration/ask/proposal/p1"]);
  });

  it("⛳ a second press still carries the SAME server-minted batchRunId", async () => {
    await renderCard();
    await userEvent.click(screen.getAllByRole("checkbox")[1]!);
    fetchMock.mockResolvedValueOnce(
      json(200, {
        outcomes: [{ ref: "p1:0", status: "planned", postId: "new-1" }],
      }),
    );
    fetchMock.mockResolvedValueOnce(json(200, {}));
    await userEvent.click(screen.getByRole("button", { name: "Add 1 to planner" }));
    await screen.findByRole("status");
    expect(batchPlanBody().batchRunId).toBe(PROPOSAL.batchRunId);
  });
});
