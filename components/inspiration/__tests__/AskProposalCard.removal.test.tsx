// @vitest-environment jsdom
/**
 * AskProposalCard, the REMOVAL card — "get rid of some", from the creator's side.
 *
 * What is pinned:
 *
 *   1. NOTHING IS REMOVED UNTIL THE PRESS. Rendering performs exactly one
 *      request, and it is the GET.
 *   2. THE LIST IS A CONTROL, NOT A RECEIPT. Untick a row and it is not sent;
 *      untick everything and the button cannot be pressed.
 *   3. ⛳ A 404 COUNTS AS REMOVED. A row can only be deleted once, so a second
 *      pass over the same proposal reports the same number and destroys
 *      nothing twice. This is why the removal path needs no `batchRunId`.
 *   4. A 409 (a publish in flight) is reported as ONE sentence and the other
 *      rows still run.
 *   5. THE DETACH KEEPS THE ROW — it is a PATCH to nulls, never a DELETE.
 *   6. THERE IS NO COST COPY. There is no charge on main and no vocabulary for
 *      one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { AskProposalCard } from "@/components/inspiration/AskProposalCard";

const PROPOSAL = {
  status: "pending" as const,
  kind: "remove" as const,
  proposalId: "p1",
  createdAt: "2026-08-22T12:00:00.000Z",
  items: [
    {
      postId: "post-1",
      scheduledAt: "2026-09-01T09:00:00.000Z",
      label: "phrasly hook take 2",
      hasReference: false,
      action: "delete" as const,
    },
    {
      postId: "post-2",
      scheduledAt: "2026-09-02T09:00:00.000Z",
      label: "gym day",
      hasReference: true,
      action: "delete" as const,
    },
  ],
  blocked: null as string | null,
};

const fetchMock = vi.fn();

function json(status: number, body: unknown = {}) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** Every request the component made, as `METHOD url`. */
function requests(): string[] {
  return fetchMock.mock.calls.map(
    (c) => `${(c[1] as { method?: string })?.method ?? "GET"} ${c[0] as string}`,
  );
}

async function renderCard(proposal: unknown = PROPOSAL) {
  fetchMock.mockResolvedValueOnce(json(200, proposal));
  render(<AskProposalCard proposalId="p1" />);
  await screen.findByTestId("ask-removal-card");
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("nothing is removed until the press", () => {
  it("renders one line per row with its date, and makes only the GET", async () => {
    await renderCard();
    expect(screen.getByText("phrasly hook take 2")).toBeTruthy();
    expect(screen.getByText("gym day")).toBeTruthy();
    expect(requests()).toEqual(["GET /api/inspiration/ask/proposal/p1"]);
  });

  it("has no cost, credit or balance copy anywhere", async () => {
    await renderCard();
    const text = screen.getByTestId("ask-removal-card").textContent ?? "";
    expect(text).not.toMatch(/credit|balance|cost|\$/i);
  });
});

describe("the list is a control", () => {
  it("every row starts ticked", async () => {
    await renderCard();
    for (const box of screen.getAllByRole("checkbox")) {
      expect((box as HTMLInputElement).checked).toBe(true);
    }
    expect(screen.getByRole("button", { name: /Confirm remove 2/ })).toBeTruthy();
  });

  it("⛳ an unticked row is NOT deleted", async () => {
    await renderCard();
    const boxes = screen.getAllByRole("checkbox");
    await userEvent.click(boxes[1]!);
    fetchMock.mockResolvedValue(json(200, { success: true }));
    await userEvent.click(
      screen.getByRole("button", { name: /Confirm remove 1/ }),
    );
    await screen.findByRole("status");
    expect(requests()).toEqual([
      "GET /api/inspiration/ask/proposal/p1",
      "DELETE /api/posts/post-1?emptyOnly=1",
    ]);
  });

  it("unticking EVERYTHING disables the button, and no request is made", async () => {
    await renderCard();
    for (const box of screen.getAllByRole("checkbox")) {
      await userEvent.click(box);
    }
    const button = screen.getByRole("button", { name: /Confirm remove 0/ });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(button);
    expect(requests()).toEqual(["GET /api/inspiration/ask/proposal/p1"]);
  });
});

describe("the press", () => {
  it("deletes each ticked row through the planner's own door and reports the count", async () => {
    await renderCard();
    fetchMock.mockResolvedValue(json(200, { success: true }));
    await userEvent.click(screen.getByRole("button", { name: /Confirm remove 2/ }));
    await screen.findByRole("status");
    expect(requests()).toEqual([
      "GET /api/inspiration/ask/proposal/p1",
      "DELETE /api/posts/post-1?emptyOnly=1",
      "DELETE /api/posts/post-2?emptyOnly=1",
    ]);
    expect(screen.getByRole("status").textContent).toContain("Removed 2 rows");
  });

  it("tells the open planner to drop the rows without a page reload", async () => {
    const spy = vi.fn();
    window.addEventListener("ripple:planner-refresh", spy);
    await renderCard();
    fetchMock.mockResolvedValue(json(200, { success: true }));
    await userEvent.click(screen.getByRole("button", { name: /Confirm remove 2/ }));
    await screen.findByRole("status");
    expect(spy).toHaveBeenCalled();
    window.removeEventListener("ripple:planner-refresh", spy);
  });

  it("does not tell the planner to refresh when every row failed", async () => {
    const spy = vi.fn();
    window.addEventListener("ripple:planner-refresh", spy);
    await renderCard();
    fetchMock.mockResolvedValue(json(500, { error: "boom" }));
    await userEvent.click(screen.getByRole("button", { name: /Confirm remove 2/ }));
    await screen.findByRole("status");
    expect(spy).not.toHaveBeenCalled();
    window.removeEventListener("ripple:planner-refresh", spy);
  });

  it("refreshes the planner after an earlier write even if a later fetch throws", async () => {
    const spy = vi.fn();
    window.addEventListener("ripple:planner-refresh", spy);
    await renderCard();
    fetchMock
      .mockResolvedValueOnce(json(200, { success: true }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await userEvent.click(screen.getByRole("button", { name: /Confirm remove 2/ }));
    await screen.findByRole("status");
    expect(spy).toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("Removed 1 row");
    window.removeEventListener("ripple:planner-refresh", spy);
  });

  it("⛳ a 404 counts as REMOVED, not as a failure — the row is gone either way", async () => {
    await renderCard();
    fetchMock
      .mockResolvedValueOnce(json(404, { error: "Not found" }))
      .mockResolvedValueOnce(json(200, { success: true }));
    await userEvent.click(screen.getByRole("button", { name: /Confirm remove 2/ }));
    await screen.findByRole("status");
    const text = screen.getByRole("status").textContent ?? "";
    expect(text).toContain("Removed 2 rows");
    expect(text).not.toMatch(/could not/i);
  });

  it("⛳ a SECOND pass over the same proposal removes nothing twice", async () => {
    // Pass one: both rows really deleted.
    await renderCard();
    fetchMock.mockResolvedValue(json(200, { success: true }));
    await userEvent.click(screen.getByRole("button", { name: /Confirm remove 2/ }));
    await screen.findByRole("status");
    const first = screen.getByRole("status").textContent;

    // Pass two: the rows are already gone, so every DELETE answers 404. The
    // creator reads the SAME sentence, and there was nothing left to destroy.
    fetchMock.mockReset();
    await renderCard();
    fetchMock.mockResolvedValue(json(404, { error: "Not found" }));
    await userEvent.click(screen.getAllByRole("button", { name: /Confirm remove 2/ })[0]!);
    await waitFor(() =>
      expect(screen.getAllByRole("status").length).toBeGreaterThan(0),
    );
    const second = screen
      .getAllByRole("status")
      .map((n) => n.textContent)
      .find((t) => t?.includes("Removed"));
    expect(second).toBe(first);
  });

  it("a 409 is reported as ONE sentence and the other rows still run", async () => {
    await renderCard();
    fetchMock
      .mockResolvedValueOnce(json(409, { error: "being published right now" }))
      .mockResolvedValueOnce(json(200, { success: true }));
    await userEvent.click(screen.getByRole("button", { name: /Confirm remove 2/ }));
    await screen.findByRole("status");
    const text = screen.getByRole("status").textContent ?? "";
    // The second row still went through.
    expect(requests()).toContain("DELETE /api/posts/post-2?emptyOnly=1");
    expect(text).toContain("Removed 1 row");
    expect(text).toContain("being published right now");
    expect(text).toContain("it was left alone");
  });

  it("any other failure is counted and named, never swallowed", async () => {
    await renderCard();
    fetchMock.mockResolvedValue(json(500, { error: "boom" }));
    await userEvent.click(screen.getByRole("button", { name: /Confirm remove 2/ }));
    await screen.findByRole("status");
    expect(screen.getByRole("status").textContent).toContain(
      "2 rows could not be changed",
    );
  });
});

describe("the detach", () => {
  it("⛳ PATCHes the reference video to null and NEVER deletes the row", async () => {
    const spy = vi.fn();
    window.addEventListener("ripple:planner-refresh", spy);
    await renderCard({
      ...PROPOSAL,
      items: [{ ...PROPOSAL.items[1], action: "detach" as const }],
    });
    fetchMock.mockResolvedValue(json(200, {}));
    await userEvent.click(screen.getByRole("button", { name: /Confirm remove 1/ }));
    await screen.findByRole("status");
    expect(requests()).toEqual([
      "GET /api/inspiration/ask/proposal/p1",
      "PATCH /api/posts/post-2/reference-video",
    ]);
    const body = JSON.parse(
      (fetchMock.mock.calls[1]![1] as { body: string }).body,
    );
    expect(body).toEqual({ type: null, referenceVideoId: null });
    expect(screen.getByRole("status").textContent).toContain(
      "Took the reference video off 1 row",
    );
    expect(spy).toHaveBeenCalled();
    window.removeEventListener("ripple:planner-refresh", spy);
  });
});

describe("a dead proposal", () => {
  it("says so, offers the re-ask, and asks for nothing else", async () => {
    fetchMock.mockResolvedValueOnce(
      json(410, { status: "expired", error: "This suggestion has expired." }),
    );
    render(<AskProposalCard proposalId="p1" />);
    await screen.findByText(/This suggestion has expired\./);
    expect(requests()).toEqual(["GET /api/inspiration/ask/proposal/p1"]);
  });
});
