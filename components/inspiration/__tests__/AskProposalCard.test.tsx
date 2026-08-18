// @vitest-environment jsdom
/**
 * AskProposalCard — the confirm button, and the two lies it must never tell.
 *
 * The interesting tests here are the first two, and both were written RED
 * against a deliberately broken card before the real one existed:
 *
 *  1. A DOUBLE CLICK SUBMITS TWICE. `setState` is async, so two clicks inside
 *     one frame both read the pre-click state and both pass a state-only
 *     guard. Against a state-only guard this test sees two POSTs. It is not a
 *     theoretical race: it is one impatient press on a slow connection, and
 *     the cost is a second set of planner rows.
 *
 *  2. AN ALREADY-APPLIED PROPOSAL RENDERS AS A FRESH SUCCESS. The server
 *     replays the recorded summary to every confirm after the first, and a
 *     card that renders that replay as "Added 12 rows" tells the creator they
 *     just did something they did not do. Twelve rows exist either way, so the
 *     only observable difference is the sentence, which is exactly why it is
 *     easy to get wrong and worth pinning.
 *
 * Everything else pins the blast radius (it must be on screen BEFORE the
 * click), the subtraction-only exclude rule, and the no-guaranteed-no-op retry
 * rule that AddToPlannerSlideout already encodes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";
import { AskProposalCard } from "@/components/inspiration/AskProposalCard";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

const PROPOSAL_ID = "prop-abc";

const ITEMS = [
  {
    ref: `${PROPOSAL_ID}:0`,
    source: "TREND_VIDEO" as const,
    videoId: "v1",
    handle: "skincarequeen",
    thumbnailUrl: "https://cdn.example.com/a.jpg",
    postedAt: "2026-08-03T00:00:00.000Z",
    hasScript: true,
  },
  {
    ref: `${PROPOSAL_ID}:1`,
    source: "PUBLIC_CREATOR_VIDEO" as const,
    videoId: "v2",
    handle: "glowupdaily",
    thumbnailUrl: "https://cdn.example.com/b.jpg",
    postedAt: "2026-08-11T00:00:00.000Z",
    hasScript: false,
  },
  {
    ref: `${PROPOSAL_ID}:2`,
    source: "TREND_VIDEO" as const,
    videoId: "v3",
    handle: null,
    thumbnailUrl: null,
    postedAt: null,
    hasScript: true,
  },
];

const CAMPAIGN_NAMES = { "camp-1": "Phrasly" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const PENDING_READ = {
  status: "pending",
  proposalId: PROPOSAL_ID,
  campaignId: "camp-1",
  createdAt: "2026-08-16T00:00:00.000Z",
  items: ITEMS,
};

let fetchMock: ReturnType<typeof vi.fn>;

/** Read door answers `read`; the confirm door answers `confirm`. */
function stubFetch(read: () => Response, confirm?: () => Response) {
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : String(input);
    if (url.includes("/api/inspiration/ask/proposal/")) return read();
    if (url.includes("/api/posts/batch-plan")) {
      if (!confirm) throw new Error("unexpected confirm");
      return confirm();
    }
    throw new Error(`unstubbed ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
}

function confirmCalls() {
  return fetchMock.mock.calls.filter((c) =>
    String(c[0]).includes("/api/posts/batch-plan"),
  );
}

function renderCard() {
  return render(
    <AskProposalCard proposalId={PROPOSAL_ID} campaignNames={CAMPAIGN_NAMES} />,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ═══════════════════════════════════════════════════════════════════════════
// 1 — THE DOUBLE CLICK
// ═══════════════════════════════════════════════════════════════════════════

describe("AskProposalCard — one press, one confirm", () => {
  it("two clicks in the same frame send exactly ONE confirm", async () => {
    // The confirm never settles during the test, which is the realistic shape
    // of the bug: the window between click one and the response is precisely
    // when click two lands.
    let release: (() => void) | null = null;
    const inFlight = new Promise<Response>((resolve) => {
      release = () => resolve(json({ applied: true, createdPostIds: [], outcomes: [] }));
    });
    fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/inspiration/ask/proposal/")) return json(PENDING_READ);
      if (url.includes("/api/posts/batch-plan")) return inFlight;
      throw new Error(`unstubbed ${url}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    renderCard();
    const button = await screen.findByTestId("ask-proposal-confirm");

    // Both clicks dispatched before React can flush a state update between
    // them. A state-only guard passes both; the ref guard stops the second.
    await act(async () => {
      button.click();
      button.click();
    });

    expect(confirmCalls()).toHaveLength(1);

    await act(async () => {
      release!();
      await inFlight;
    });
  });

  it("locks the button and freezes the list while a confirm is in flight", async () => {
    let release: (() => void) | null = null;
    const inFlight = new Promise<Response>((resolve) => {
      release = () => resolve(json({ applied: true, createdPostIds: ["p1"], outcomes: [] }));
    });
    fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/inspiration/ask/proposal/")) return json(PENDING_READ);
      return inFlight;
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    renderCard();
    const button = await screen.findByTestId("ask-proposal-confirm");
    await act(async () => {
      button.click();
    });

    expect(screen.getByTestId("ask-proposal-confirm")).toBeDisabled();
    // The list is still there, and no longer editable.
    for (const box of screen.getAllByRole("checkbox")) {
      expect(box).toBeDisabled();
    }

    await act(async () => {
      release!();
      await inFlight;
    });
  });

  it("keeps saying WHICH campaign while the confirm is in flight", async () => {
    // Found by a screenshot, not by a test: freezing only the item list
    // dropped `campaignId`, so the header flipped to "Not tied to a campaign"
    // at the exact moment the rows were being written into Phrasly. Every
    // assertion at the time was about the pending state.
    let release: (() => void) | null = null;
    const inFlight = new Promise<Response>((resolve) => {
      release = () => resolve(json({ applied: true, createdPostIds: ["p1"], outcomes: [] }));
    });
    fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/inspiration/ask/proposal/")) return json(PENDING_READ);
      return inFlight;
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    renderCard();
    await screen.findByTestId("ask-proposal-card");
    fireEvent.click(screen.getAllByRole("checkbox")[0]!);
    await act(async () => {
      screen.getByTestId("ask-proposal-confirm").click();
    });

    const card = screen.getByTestId("ask-proposal-card");
    expect(card.textContent).toContain("Phrasly");
    expect(card.textContent).not.toContain("Not tied to a campaign");
    // And the count is what was actually SENT, not the whole proposal.
    expect(screen.getByTestId("ask-proposal-count").textContent).toBe("2 of 3 rows");

    await act(async () => {
      release!();
      await inFlight;
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 — ALREADY ADDED IS NOT A FRESH SUCCESS
// ═══════════════════════════════════════════════════════════════════════════

describe("AskProposalCard — an applied proposal is never a fresh success", () => {
  it("the READ door reporting `applied` renders as already added, with no button", async () => {
    stubFetch(() =>
      json({
        status: "applied",
        proposalId: PROPOSAL_ID,
        createdPostIds: ["p1", "p2", "p3"],
        skippedRefs: [],
      }),
    );
    renderCard();

    const card = await screen.findByTestId("ask-proposal-applied");
    expect(card.textContent).toContain("Already added");
    expect(card.textContent).toContain("3 rows");
    expect(card.textContent).toContain("Nothing was added again");
    // It must NOT claim this press did anything.
    expect(card.textContent).not.toContain("Added to your planner");
    expect(screen.queryByTestId("ask-proposal-confirm")).toBeNull();
  });

  it("the CONFIRM door replaying its summary (no `outcomes`) also reads as already added", async () => {
    stubFetch(
      () => json(PENDING_READ),
      // The replay shape the server sends after the first confirm: ids, no
      // per-item reasons, because none were recorded.
      () => json({ proposalId: PROPOSAL_ID, applied: true, createdPostIds: ["p1", "p2"], skippedRefs: [] }),
    );
    renderCard();
    (await screen.findByTestId("ask-proposal-confirm")).click();

    const card = await screen.findByTestId("ask-proposal-applied");
    expect(card.textContent).toContain("Already added");
    expect(card.textContent).not.toContain("Added to your planner");
  });

  it("a FRESH apply (with `outcomes`) does read as a fresh success", async () => {
    stubFetch(
      () => json(PENDING_READ),
      () =>
        json({
          proposalId: PROPOSAL_ID,
          applied: true,
          createdPostIds: ["p1", "p2", "p3"],
          skippedRefs: [],
          outcomes: ITEMS.map((i) => ({ ref: i.ref, status: "planned", postId: "p" })),
        }),
    );
    renderCard();
    (await screen.findByTestId("ask-proposal-confirm")).click();

    const card = await screen.findByTestId("ask-proposal-applied");
    expect(card.textContent).toContain("Added to your planner");
    expect(card.textContent).toContain("3 rows added");
    expect(card.textContent).not.toContain("Already added");
    expect(screen.getByText("Open the planner")).toBeInTheDocument();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE BLAST RADIUS, BEFORE THE CLICK
// ═══════════════════════════════════════════════════════════════════════════

describe("AskProposalCard — what the creator sees before pressing", () => {
  it("names the row count, the campaign, the dates, and the price", async () => {
    stubFetch(() => json(PENDING_READ));
    renderCard();
    const card = await screen.findByTestId("ask-proposal-card");

    expect(screen.getByTestId("ask-proposal-count").textContent).toBe("3 of 3 rows");
    expect(card.textContent).toContain("Phrasly");
    expect(card.textContent).toContain("Posted");
    // Stated, never implied. Silence about price reads as "unknown".
    expect(screen.getByTestId("ask-proposal-credits").textContent).toBe("0 credits now");
    expect(card.textContent).toContain("charged later");
  });

  it("counts how many of the videos actually have a script", async () => {
    stubFetch(() => json(PENDING_READ));
    renderCard();
    await screen.findByTestId("ask-proposal-card");
    expect(screen.getByTestId("ask-proposal-scripts").textContent).toBe(
      "2 of 3 have scripts",
    );
  });

  it("never invents a start date when the proposal carries no schedule", async () => {
    // `PENDING_READ` has no `schedule`, which is BOTH the pre-schedule blob
    // shape AND the live case where the agent asked for nothing — or asked for
    // a past date and was refused (`normalizeProposalSchedule`). In all of them
    // the door falls back to now+1h, so the card says that and nothing fancier,
    // and the video-date row stays labelled as the VIDEOS' dates.
    stubFetch(() => json(PENDING_READ));
    renderCard();
    const card = await screen.findByTestId("ask-proposal-card");
    expect(card.textContent).toContain("Video dates");
    expect(screen.getByTestId("ask-proposal-timing").textContent).toBe(
      "Spread out from about an hour from now, 4 hours apart",
    );
    // The words that would signal a chosen start must not appear.
    expect(card.textContent).not.toContain("Starts ");
    expect(card.textContent).not.toContain("a day");
  });

  it("states the REAL start date and rate when the proposal carries one", async () => {
    stubFetch(() =>
      json({ ...PENDING_READ, schedule: { startDate: "2026-09-01", perDay: 3 } }),
    );
    renderCard();
    await screen.findByTestId("ask-proposal-card");

    // ⚠️ THE WHOLE STRING, NOT `toContain`. SWC drops the leading space of a
    // text node that follows an expression and wraps, so "3 a day" can ship as
    // "3a day" — which `toContain("a day")` passes happily. Every number in
    // this row is concatenated in JS for that reason, and asserted whole here
    // to prove it. (Only a screenshot proves it in the real Next build.)
    expect(screen.getByTestId("ask-proposal-timing").textContent).toBe(
      "Starts Sep 1, 3 a day",
    );
  });

  it("⚠️ prints the stored ET calendar date, whatever zone the browser is in", async () => {
    // `startDate` is ALREADY an America/New_York calendar date. Letting the
    // browser's own zone reinterpret it is how a creator on the west coast
    // reads "Aug 31" for a row the server will land on Sep 1.
    stubFetch(() =>
      json({ ...PENDING_READ, schedule: { startDate: "2026-09-01", perDay: 1 } }),
    );
    renderCard();
    await screen.findByTestId("ask-proposal-card");

    const timing = screen.getByTestId("ask-proposal-timing").textContent;
    expect(timing).toBe("Starts Sep 1, one a day");
    expect(timing).not.toContain("Aug 31");
  });

  it("lists EVERY row with its handle, date and whether a script was found", async () => {
    stubFetch(() => json(PENDING_READ));
    renderCard();
    await screen.findByTestId("ask-proposal-card");

    expect(screen.getByText("@skincarequeen")).toBeInTheDocument();
    expect(screen.getByText("@glowupdaily")).toBeInTheDocument();
    // A row the corpus has no handle for is still shown, not dropped.
    expect(screen.getByText("Unknown creator")).toBeInTheDocument();
    expect(screen.getAllByText("Script found")).toHaveLength(2);
    expect(screen.getAllByText("No script")).toHaveLength(1);
    expect(screen.getByText("No date")).toBeInTheDocument();
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
  });

  it("says plainly when it cannot name the campaign, rather than guessing", async () => {
    stubFetch(() => json(PENDING_READ));
    render(<AskProposalCard proposalId={PROPOSAL_ID} />);
    const card = await screen.findByTestId("ask-proposal-card");
    expect(card.textContent).toContain("One of your campaigns");
  });

  it("prints Stage before the confirm button, even for the default", async () => {
    stubFetch(() => json(PENDING_READ));
    renderCard();
    const card = await screen.findByTestId("ask-proposal-card");
    const phase = await screen.findByTestId("ask-proposal-phase");
    const button = screen.getByTestId("ask-proposal-confirm");

    expect(card.textContent).toContain("Stage");
    expect(phase.textContent).toBe("Not started");
    expect(
      phase.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByTestId("ask-proposal-phase-consequence")).toBeNull();
  });

  it("names a non-default stage and warns only for Posted", async () => {
    stubFetch(() => json({ ...PENDING_READ, phase: "POSTED" }));
    renderCard();
    const phase = await screen.findByTestId("ask-proposal-phase");
    const note = screen.getByTestId("ask-proposal-phase-consequence");
    const button = screen.getByTestId("ask-proposal-confirm");

    expect(phase.textContent).toBe("Posted");
    expect(note.textContent).toBe(
      "These go in as already posted, so Ripple will not post them for you. That cannot be undone on these rows.",
    );
    expect(note.textContent).not.toMatch(/[—–]/);
    expect(
      note.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("names Filming without the Posted warning", async () => {
    stubFetch(() => json({ ...PENDING_READ, phase: "FILMING" }));
    renderCard();
    expect((await screen.findByTestId("ask-proposal-phase")).textContent).toBe(
      "Filming",
    );
    expect(screen.queryByTestId("ask-proposal-phase-consequence")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// EXCLUDE — SUBTRACTION ONLY
// ═══════════════════════════════════════════════════════════════════════════

describe("AskProposalCard — exclude can only shrink the set", () => {
  it("un-ticking a row sends it in `exclude` and updates the count and the button", async () => {
    stubFetch(
      () => json(PENDING_READ),
      () =>
        json({ proposalId: PROPOSAL_ID, applied: true, createdPostIds: ["p1", "p2"], skippedRefs: [], outcomes: [] }),
    );
    renderCard();
    await screen.findByTestId("ask-proposal-card");

    fireEvent.click(screen.getAllByRole("checkbox")[1]!);
    expect(screen.getByTestId("ask-proposal-count").textContent).toBe("2 of 3 rows");
    expect(screen.getByTestId("ask-proposal-confirm").textContent).toContain("Add 2 rows");

    screen.getByTestId("ask-proposal-confirm").click();
    await waitFor(() => expect(confirmCalls()).toHaveLength(1));

    const body = JSON.parse(String(confirmCalls()[0]![1]!.body)) as {
      proposalId: string;
      exclude?: string[];
    };
    expect(body.proposalId).toBe(PROPOSAL_ID);
    expect(body.exclude).toEqual([`${PROPOSAL_ID}:1`]);
  });

  it("sends NO `exclude` key when nothing was un-ticked", async () => {
    stubFetch(
      () => json(PENDING_READ),
      () => json({ proposalId: PROPOSAL_ID, applied: true, createdPostIds: [], skippedRefs: [], outcomes: [] }),
    );
    renderCard();
    (await screen.findByTestId("ask-proposal-confirm")).click();
    await waitFor(() => expect(confirmCalls()).toHaveLength(1));
    const body = JSON.parse(String(confirmCalls()[0]![1]!.body)) as Record<string, unknown>;
    expect(body).not.toHaveProperty("exclude");
  });

  it("un-ticking everything disables the button instead of sending an empty confirm", async () => {
    stubFetch(() => json(PENDING_READ));
    renderCard();
    await screen.findByTestId("ask-proposal-card");
    for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);

    expect(screen.getByTestId("ask-proposal-confirm")).toBeDisabled();
    expect(screen.getByText("Pick at least one video to add.")).toBeInTheDocument();
    screen.getByTestId("ask-proposal-confirm").click();
    expect(confirmCalls()).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// REFUSALS — RENDERED HONESTLY
// ═══════════════════════════════════════════════════════════════════════════

const STALE = "That suggestion has expired. Ask again and confirm the new list.";

describe("AskProposalCard — refusals", () => {
  it("410 on the read door: the server's sentence, greyed, no button", async () => {
    stubFetch(() => json({ status: "expired", error: STALE }, 410));
    renderCard();
    const card = await screen.findByTestId("ask-proposal-expired");
    expect(card.textContent).toContain(STALE);
    expect(screen.queryByTestId("ask-proposal-confirm")).toBeNull();
    expect(screen.queryByTestId("ask-proposal-retry")).toBeNull();
  });

  it("410 on the confirm door: the same treatment, from a live card", async () => {
    stubFetch(
      () => json(PENDING_READ),
      () => json({ error: STALE }, 410),
    );
    renderCard();
    (await screen.findByTestId("ask-proposal-confirm")).click();
    const card = await screen.findByTestId("ask-proposal-expired");
    expect(card.textContent).toContain(STALE);
    expect(screen.queryByTestId("ask-proposal-confirm")).toBeNull();
  });

  it("400 UNKNOWN_PROPOSAL_REF renders the message verbatim and offers NO retry", async () => {
    const msg = "One of those videos isn't part of this suggestion.";
    stubFetch(
      () => json(PENDING_READ),
      () => json({ error: msg, code: "UNKNOWN_PROPOSAL_REF" }, 400),
    );
    renderCard();
    (await screen.findByTestId("ask-proposal-confirm")).click();
    const card = await screen.findByTestId("ask-proposal-failed");
    expect(card.textContent).toContain(msg);
    // A rule does not stop being a rule if you press it again.
    expect(screen.queryByTestId("ask-proposal-retry")).toBeNull();
  });

  it("400 EMPTY_CONFIRM renders the server's message verbatim", async () => {
    const msg = "Pick at least one video to add.";
    stubFetch(
      () => json(PENDING_READ),
      () => json({ error: msg, code: "EMPTY_CONFIRM" }, 400),
    );
    renderCard();
    (await screen.findByTestId("ask-proposal-confirm")).click();
    const card = await screen.findByTestId("ask-proposal-failed");
    expect(card.textContent).toContain(msg);
  });

  it("429 is the ONE refusal that keeps a retry, because it is true now and false later", async () => {
    stubFetch(
      () => json(PENDING_READ),
      () => json({ error: "Too many requests. Wait a moment." }, 429),
    );
    renderCard();
    (await screen.findByTestId("ask-proposal-confirm")).click();
    await screen.findByTestId("ask-proposal-failed");
    expect(screen.getByTestId("ask-proposal-retry")).toBeInTheDocument();
  });

  it("409 CONFIRM_IN_FLIGHT reads as in-flight, not as a failure", async () => {
    const msg = "These are still being added. Give it a moment, then refresh.";
    stubFetch(
      () => json(PENDING_READ),
      () => json({ error: msg, code: "CONFIRM_IN_FLIGHT" }, 409),
    );
    renderCard();
    (await screen.findByTestId("ask-proposal-confirm")).click();
    await waitFor(() =>
      expect(screen.getByTestId("ask-proposal-confirm")).toBeDisabled(),
    );
    expect(screen.getByTestId("ask-proposal-card").textContent).toContain(msg);
    expect(screen.queryByTestId("ask-proposal-failed")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// PARTIAL — NAMED, AND WITHOUT A RETRY THAT CANNOT WORK
// ═══════════════════════════════════════════════════════════════════════════

describe("AskProposalCard — a partial apply", () => {
  const PARTIAL = {
    proposalId: PROPOSAL_ID,
    applied: true,
    createdPostIds: ["p1", "p2"],
    skippedRefs: [`${PROPOSAL_ID}:2`],
    outcomes: [
      { ref: `${PROPOSAL_ID}:0`, status: "planned", postId: "p1" },
      { ref: `${PROPOSAL_ID}:1`, status: "planned", postId: "p2" },
      {
        ref: `${PROPOSAL_ID}:2`,
        status: "failed",
        phase: "commit",
        code: "NO_LINKED_ACCOUNT",
        message: "Connect a TikTok account before planning this one.",
      },
    ],
    // The server reports what a retry WOULD re-run. It is NOT a claim that
    // this door can re-run it.
    retryable: [`${PROPOSAL_ID}:2`],
  };

  it("shows both counts and names each failure with the server's own reason", async () => {
    stubFetch(
      () => json(PENDING_READ),
      () => json(PARTIAL),
    );
    renderCard();
    (await screen.findByTestId("ask-proposal-confirm")).click();

    const card = await screen.findByTestId("ask-proposal-partial");
    expect(card.textContent).toContain("2 added, 1 failed");
    expect(card.textContent).toContain(
      "Connect a TikTok account before planning this one.",
    );
  });

  it("offers NO retry button, because the proposal is already spent", async () => {
    // `finishConfirm` calls `markAskProposalApplied` unconditionally, so a
    // second confirm is answered from the recorded summary and mints nothing.
    // A "Retry the 1" button here would be a guaranteed no-op dressed as a
    // recovery, which is the rule AddToPlannerSlideout already encodes.
    stubFetch(
      () => json(PENDING_READ),
      () => json(PARTIAL),
    );
    renderCard();
    (await screen.findByTestId("ask-proposal-confirm")).click();
    const card = await screen.findByTestId("ask-proposal-partial");

    expect(screen.queryByTestId("ask-proposal-retry")).toBeNull();
    expect(screen.queryByTestId("ask-proposal-confirm")).toBeNull();
    // And it says what DOES work.
    expect(card.textContent).toContain("Ask again to plan the 1 that failed");
  });
});
