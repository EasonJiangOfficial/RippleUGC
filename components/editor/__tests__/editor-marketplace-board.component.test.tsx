// @vitest-environment jsdom
/**
 * The EDITOR marketplace surface — rendered, not described.
 *
 * ═══ THE HEADLINE CONTRACT: Q14's TWO OUTCOMES MUST NOT LOOK THE SAME ══════
 * "Nobody claimed it, refunded" and "an editor claimed it and never delivered,
 * refunded" are different stories. The read model keeps them apart
 * (marketplace-request-queue.test.ts); these tests prove the UI does too — by
 * comparing the two rows' RENDERED TEXT and asserting they differ, rather than
 * by asserting a class name, which would keep passing if both rows said
 * "Cancelled" in different colours.
 *
 * The second contract is the RACE: losing a claim is a normal outcome of a
 * first-to-claim pool, so a 409 must not render in the failure tone.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import {
  EditorClaimedJobsPanel,
  EditorMarketplaceBoard,
} from "@/components/editor/EditorMarketplaceBoard";
import {
  AT_CAPACITY_QUEUE,
  CLAIMED_ONLY_QUEUE,
  MY_CLAIMED,
  DELIVERED_ONLY_QUEUE,
  EMPTY_QUEUE,
  EMPTY_CAPACITY,
  INACTIVE_QUEUE,
  LAPSED_ONLY_QUEUE,
  NOW,
  POPULATED_QUEUE,
} from "@/e2e/visual/fixtures/editor-marketplace";

// framer-motion's animation loop is irrelevant here and adds jsdom noise.
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

/**
 * The job slide-out mounts `VideoDetailBody`, whose two children fetch on their
 * own (insights, and the player's media probe). Neither is under test here, and
 * an unstubbed relative-URL fetch in jsdom rejects OUTSIDE any assertion — the
 * teardown-error class that exits 1 with zero failed tests. One inert stub, so
 * both settle into their own handled failure paths.
 */
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 500 })),
  );
});
afterEach(() => vi.unstubAllGlobals());

function renderBoard(props: Partial<Parameters<typeof EditorMarketplaceBoard>[0]> = {}) {
  return render(
    <EditorMarketplaceBoard queue={{ ...POPULATED_QUEUE, claimed: [], capacity: EMPTY_CAPACITY }} now={NOW} {...props} />,
  );
}

// ═══════════════════════════════════════════════════════════════════════════
describe("Q14 — the two timeout outcomes are visibly different stories", () => {
  it("renders a distinct badge, reason and copy for each cause", () => {
    renderBoard({ queue: LAPSED_ONLY_QUEUE });

    const badges = screen.getAllByTestId("editor-lapse-badge");
    const reasons = badges.map((b) => b.getAttribute("data-lapse-reason"));
    expect(reasons).toEqual([
      "CLAIM_TIMEOUT",
      "DELIVERY_TIMEOUT",
      "DELIVERY_TIMEOUT",
    ]);

    const unclaimedBadge = badges[0].textContent ?? "";
    const undeliveredBadge = badges[1].textContent ?? "";
    // Not merely "different colours" — DIFFERENT WORDS.
    expect(unclaimedBadge).not.toBe(undeliveredBadge);
    expect(unclaimedBadge).toMatch(/nobody claimed it/i);
    expect(undeliveredBadge).toMatch(/never delivered/i);

    const notes = screen.getAllByTestId("editor-lapse-note").map((n) => n.textContent ?? "");
    expect(notes[0]).not.toBe(notes[1]);
    expect(notes[0]).toMatch(/no editor took it/i);
    expect(notes[1]).toMatch(/an editor claimed this/i);

    // Neither of them is allowed to be the generic grey fallback.
    for (const badge of badges) {
      expect(badge.textContent).not.toMatch(/^\s*Cancelled\s*$/);
    }
  });

  it("says 'you' when the abandoned claim was the viewer's own", () => {
    renderBoard({ queue: LAPSED_ONLY_QUEUE });

    const rows = screen.getAllByTestId("editor-lapsed-row");
    // r8 — someone else's abandoned claim.
    expect(within(rows[1]).queryByTestId("editor-lapse-mine")).toBeNull();
    expect(within(rows[1]).getByTestId("editor-lapse-note").textContent).toMatch(
      /an editor claimed this/i,
    );
    // r9 — the viewer's own.
    expect(within(rows[2]).getByTestId("editor-lapse-mine").textContent).toMatch(
      /this was your claim/i,
    );
    expect(within(rows[2]).getByTestId("editor-lapse-note").textContent).toMatch(
      /you claimed this/i,
    );
  });

  it("marks a re-offered pool job so an editor knows why it is back", () => {
    renderBoard();
    const badges = screen.getAllByTestId("editor-reoffered-badge");
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toMatch(/didn't deliver/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q12.2 — claiming, and losing the race", () => {
  it("a 409 reads as 'someone got there first', NOT as an error", async () => {
    const onClaim = vi.fn(async () => ({ ok: false, status: 409 }));
    renderBoard({ onClaim });

    fireEvent.click(screen.getAllByTestId("editor-claim-button")[0]);

    await waitFor(() =>
      expect(screen.getByTestId("editor-claim-lost")).toBeTruthy(),
    );
    expect(screen.getByTestId("editor-claim-lost").textContent).toMatch(
      /another editor claimed this one first/i,
    );
    // The failure channel stays EMPTY — this is the distinction the test exists
    // for, and it is what stops a working marketplace from looking broken.
    expect(screen.queryByTestId("editor-row-error")).toBeNull();
  });

  it("a WITHDRAWN job does not blame an editor who does not exist", async () => {
    /**
     * ⛔ THE LIE THIS CLOSES. `claimEditRequest` used to answer every in-scope
     * non-AVAILABLE row with ALREADY_CLAIMED, and this board mapped every 409
     * to "another editor claimed this one first". Measured on the lane: a
     * creator withdrew qa-ea-m-1 (DELETE, 4 credits refunded) and the next
     * editor to click Accept was told a colleague had taken it. Nobody had —
     * so the editor goes looking for a person who was never involved.
     *
     * The server now sends WITHDRAWN with its own sentence. Fixing only the
     * server would have moved the false statement one layer up, which is why
     * the consumer gets its own test.
     */
    const onClaim = vi.fn(async () => ({
      ok: false,
      status: 409,
      reason: "WITHDRAWN",
      error: "This job was withdrawn and is no longer available.",
    }));
    renderBoard({ onClaim });

    fireEvent.click(screen.getAllByTestId("editor-claim-button")[0]);

    await waitFor(() =>
      expect(screen.getByTestId("editor-claim-lost")).toBeTruthy(),
    );
    const text = screen.getByTestId("editor-claim-lost").textContent ?? "";
    expect(text).toMatch(/withdrawn/i);
    expect(
      text,
      "the board must not claim another editor took a job the CREATOR withdrew",
    ).not.toMatch(/another editor/i);
    // Still the MUTED channel, not the error one: nothing went wrong.
    expect(screen.queryByTestId("editor-row-error")).toBeNull();
  });

  it("a genuine lost race still reads as the lost race", async () => {
    // The fallback has to keep working, including for an older server that
    // sends no `reason` at all — otherwise this fix trades one wrong sentence
    // for a blank one during a staggered deploy.
    const onClaim = vi.fn(async () => ({
      ok: false,
      status: 409,
      reason: "ALREADY_CLAIMED",
      error: "Another editor already claimed this request.",
    }));
    renderBoard({ onClaim });

    fireEvent.click(screen.getAllByTestId("editor-claim-button")[0]);

    await waitFor(() =>
      expect(screen.getByTestId("editor-claim-lost")).toBeTruthy(),
    );
    expect(screen.getByTestId("editor-claim-lost").textContent).toMatch(
      /another editor claimed this one first/i,
    );
  });

  it("a real failure DOES surface in the error channel", async () => {
    const onClaim = vi.fn(async () => ({
      ok: false,
      status: 500,
      error: "Something went wrong.",
    }));
    renderBoard({ onClaim });

    fireEvent.click(screen.getAllByTestId("editor-claim-button")[0]);

    await waitFor(() => expect(screen.getByTestId("editor-row-error")).toBeTruthy());
    expect(screen.queryByTestId("editor-claim-lost")).toBeNull();
  });

  it("a won claim refreshes the queue rather than mutating a local list", async () => {
    const onClaim = vi.fn(async () => ({ ok: true, status: 200 }));
    const onRefresh = vi.fn();
    renderBoard({ onClaim, onRefresh });

    fireEvent.click(screen.getAllByTestId("editor-claim-button")[0]);

    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    expect(onClaim).toHaveBeenCalledWith("r1");
    // No local optimistic insert: the server's answer is the only source of
    // truth for who owns a contested row.
    expect(screen.queryByTestId("editor-claim-lost")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⚠️ CLAIMED JOBS MOVED OFF THIS PAGE ENTIRELY. Owner: *"que shows both of
 * them"* — /editor/queue is now the one place for work in flight, so
 * `EditorClaimedJobsPanel` renders these rows there, beside the assigned Drive
 * pool. Same card, same slide-out, same upload; different page.
 */
function renderClaimedPanel(
  props: Partial<Parameters<typeof EditorClaimedJobsPanel>[0]> = {},
) {
  return render(
    <EditorClaimedJobsPanel
      rows={CLAIMED_ONLY_QUEUE.claimed}
      capacity={CLAIMED_ONLY_QUEUE.capacity}
      now={NOW}
      {...props}
    />,
  );
}

/**
 * ⚠️ THE DELIVER PANEL MOVED INTO THE SLIDE-OUT and is no longer on the card.
 * Owner's ask was a slide-out with *"a place to upload the final video"*, and
 * shipping the panel in BOTH places would have meant two upload affordances to
 * keep in step — the exact failure that left a bare native `<input type=file>`
 * on the card for as long as it was there. So every test below opens the job
 * first. What is asserted about the panel itself is unchanged.
 */
function openDeliverPanel() {
  fireEvent.click(screen.getByTestId("editor-open-deliver"));
  return screen.getByTestId("editor-deliver-form");
}

describe("the deliver flow", () => {
  it("requires every finished slot and keeps unchanged revision cuts", async () => {
    const onDeliver = vi.fn(async () => ({ ok: true, status: 200 }));
    renderClaimedPanel({ rows: [{ ...MY_CLAIMED[0], videoCount: 3, deliveries: [{ index: 0, assetPath: "edit-deliveries/old-cut.mp4" }] }], onDeliver });
    fireEvent.click(screen.getByTestId("editor-open-deliver"));
    const form = screen.getByTestId("editor-multi-deliver-form");
    const button = within(form).getByRole("button", { name: "Deliver 3 finished videos" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const second = new File(["second"], "second.mp4", { type: "video/mp4" });
    const third = new File(["third"], "third.mp4", { type: "video/mp4" });
    fireEvent.change(within(form).getByLabelText("Finished video 2"), { target: { files: [second] } });
    expect(button.disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText("Finished video 3"), { target: { files: [third] } });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(onDeliver).toHaveBeenCalledWith(MY_CLAIMED[0].id, [null, second, third], null, expect.objectContaining({ priorPaths: ["edit-deliveries/old-cut.mp4"] }));
  });
  it("Deliver stays inert until a file is attached", () => {
    renderClaimedPanel({ onDeliver: vi.fn() });
    openDeliverPanel();
    const button = screen.getByTestId("editor-deliver-button") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("passes the chosen file and the note through to the caller", async () => {
    const onDeliver = vi.fn(async () => ({ ok: true, status: 200 }));
    renderClaimedPanel({ onDeliver });
    openDeliverPanel();

    const file = new File(["cut"], "final-cut.mp4", { type: "video/mp4" });
    const input = screen.getByTestId("editor-deliver-file") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.change(screen.getByTestId("editor-deliver-note"), {
      target: { value: "  Second version has the slower hook.  " },
    });

    const button = screen.getByTestId("editor-deliver-button") as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);

    await waitFor(() => expect(onDeliver).toHaveBeenCalledTimes(1));
    // The 4th argument is the progress/cancel handle — additive, and the
    // reason the bare `fetch` PUT became `xhrPut`.
    expect(onDeliver).toHaveBeenCalledWith(
      "r4",
      [file],
      "Second version has the slower hook.",
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it("an empty note is sent as null, not as an empty string", async () => {
    const onDeliver = vi.fn(
      async (_id: string, _files: Array<File | null>, _note: string | null) => ({
        ok: true,
        status: 200,
      }),
    );
    renderClaimedPanel({ onDeliver });
    openDeliverPanel();

    const file = new File(["cut"], "final-cut.mp4", { type: "video/mp4" });
    fireEvent.change(screen.getByTestId("editor-deliver-file"), {
      target: { files: [file] },
    });
    fireEvent.click(screen.getByTestId("editor-deliver-button"));

    await waitFor(() => expect(onDeliver).toHaveBeenCalledTimes(1));
    expect(onDeliver.mock.calls[0][2]).toBeNull();
  });

  it("confirms delivery in place, and stops offering the form again", async () => {
    const onDeliver = vi.fn(async () => ({ ok: true, status: 200 }));
    renderClaimedPanel({ onDeliver });
    openDeliverPanel();

    fireEvent.change(screen.getByTestId("editor-deliver-file"), {
      target: { files: [new File(["c"], "c.mp4", { type: "video/mp4" })] },
    });
    fireEvent.click(screen.getByTestId("editor-deliver-button"));

    // TWO confirmations, deliberately: the open slide-out AND the card behind
    // it. The card is where the editor looks next, and leaving it still
    // offering "Deliver the cut" for a job that is already delivered is the
    // stale state the refresh exists to avoid.
    await waitFor(() =>
      expect(screen.getAllByTestId("editor-deliver-done")).toHaveLength(2),
    );
    expect(screen.queryByTestId("editor-deliver-form")).toBeNull();
    expect(screen.queryByTestId("editor-open-deliver")).toBeNull();
    expect(screen.getAllByTestId("editor-deliver-done")[0].textContent).toMatch(
      /the creator has been notified/i,
    );
  });

  it("a past-due claim says it is about to go back to the pool", () => {
    renderClaimedPanel({ rows: MY_CLAIMED });
    const deadlines = screen
      .getAllByTestId("editor-delivery-deadline")
      .map((n) => n.textContent ?? "");
    expect(deadlines[0]).toMatch(/to deliver/i);
    expect(deadlines[1]).toMatch(/past due/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("scope and empty states", () => {
  it("an inactive editor is told WHO grants access, not shown an empty pool", () => {
    renderBoard({ queue: INACTIVE_QUEUE });
    const card = screen.getByTestId("editor-marketplace-inactive");
    expect(card.textContent).toMatch(/granted by a ripple admin/i);
    // The pool sections are not rendered at all — an empty list here would read
    // as "the marketplace is broken".
    expect(screen.queryByTestId("editor-marketplace-available")).toBeNull();
    expect(screen.getByTestId("editor-scope-badge").textContent).toMatch(
      /no marketplace access/i,
    );
  });

  it("distinguishes a GLOBAL editor from a brand-scoped one", () => {
    const { unmount } = renderBoard({ queue: EMPTY_QUEUE });
    expect(screen.getByTestId("editor-scope-badge").textContent).toMatch(
      /all of ripple/i,
    );
    unmount();

    renderBoard({ queue: CLAIMED_ONLY_QUEUE });
    expect(screen.getByTestId("editor-scope-badge").textContent).toMatch(
      /your brand/i,
    );
  });

  it("an empty pool explains itself instead of rendering nothing", () => {
    renderBoard({ queue: EMPTY_QUEUE });
    expect(
      within(screen.getByTestId("editor-marketplace-available")).getByText(
        /no open jobs right now/i,
      ),
    ).toBeTruthy();
    // ⚠️ NO CLAIMED SECTION IS ASSERTED HERE ANY MORE — it is not on this page.
    // Its own empty state ("You have not claimed any marketplace jobs") lives
    // on /editor/queue and is covered by
    // editor-queue-two-sections.component.test.tsx.
    expect(screen.queryByTestId("editor-marketplace-claimed")).toBeNull();
    // Nothing to show ⇒ no retrospective sections at all.
    expect(screen.queryByTestId("editor-marketplace-lapsed")).toBeNull();
    expect(screen.queryByTestId("editor-marketplace-delivered")).toBeNull();
  });

  // ⚠️ DELIVERED ROWS NO LONGER RENDER ON THE MARKETPLACE AT ALL. Owner:
  // *"this should be in que if it isnt and also remove it from marketplace"*.
  // The marketplace is the open pool — what an editor could still take — and
  // a delivered row is the opposite of that; it moved to /editor/queue as its
  // own terminal section (`EditorDeliveredJobsPanel`, covered by
  // editor-queue-delivered-section.component.test.tsx).
  it("a delivered-only queue renders NOTHING extra on the marketplace — not the section, not the rows", () => {
    renderBoard({ queue: DELIVERED_ONLY_QUEUE });
    expect(screen.queryByTestId("editor-marketplace-delivered")).toBeNull();
    expect(screen.queryByTestId("editor-delivered-row")).toBeNull();
    expect(screen.queryByTestId("editor-deliver-form")).toBeNull();
    // Reads as the same empty pool a fresh editor sees — no dangling section.
    expect(
      within(screen.getByTestId("editor-marketplace-available")).getByText(
        /no open jobs right now/i,
      ),
    ).toBeTruthy();
  });

  it("a load failure is shown at page level, not as a silent empty pool", () => {
    renderBoard({ queue: null, loadError: "Could not load the marketplace." });
    expect(screen.getByTestId("editor-marketplace-error").textContent).toMatch(
      /could not load the marketplace/i,
    );
  });

  it("the loading state uses RippleLoader — `animate-spin` is banned repo-wide", () => {
    const { container } = renderBoard({ queue: null, loading: true });
    expect(screen.getByTestId("editor-marketplace-loading")).toBeTruthy();
    expect(container.querySelector(".animate-spin")).toBeNull();
  });
});


// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE 6-JOB CAP, AS THE EDITOR EXPERIENCES IT (owner, 2026-08-08: *"editors
 * cant have more than 6 jobs active in their queue"*).
 *
 * ⚠️ THE CONTROL IS DRIVEN BY THE SERVER'S COUNT, NEVER BY `claimed.length`.
 * `AT_CAPACITY_QUEUE` is byte-for-byte `POPULATED_QUEUE` with a different
 * `capacity` — the claimed LIST is identical in both — so any implementation
 * that tallied the list instead would render the two identically and every
 * assertion below would fail. That is the property this block exists for; this
 * repo has already shipped a client control more permissive than its server.
 */
describe("the 6-job active cap", () => {
  it("keeps a same-post claim available while blocking distinct jobs at capacity", () => {
    const linked = { ...AT_CAPACITY_QUEUE.available[0], scheduledPostId: "post-active" };
    const distinct = { ...AT_CAPACITY_QUEUE.available[1], scheduledPostId: "post-other" };
    renderBoard({ queue: { ...AT_CAPACITY_QUEUE, available: [linked, distinct], activeScheduledPostIds: ["post-active"] }, onClaim: async () => ({ ok: true }) });
    const buttons = screen.getAllByTestId("editor-claim-button");
    expect(buttons[0]).not.toBeDisabled();
    expect(buttons[1]).toBeDisabled();
  });

  it("keeps every new claim disabled when grandfathered work exceeds the cap", () => {
    const linked = { ...AT_CAPACITY_QUEUE.available[0], scheduledPostId: "post-active" };
    renderBoard({
      queue: {
        ...AT_CAPACITY_QUEUE,
        available: [linked],
        activeScheduledPostIds: ["post-active", "post-other"],
        capacity: { activeClaims: 7, maxActiveClaims: 6, atCapacity: true },
      },
      onClaim: async () => ({ ok: true }),
    });
    expect(screen.getByTestId("editor-claim-button")).toBeDisabled();
  });

  it("always shows the count, even with headroom — a limit discovered by refusal reads as a bug", () => {
    renderBoard();
    const strip = screen.getByTestId("editor-capacity-strip");
    expect(strip).toHaveAttribute("data-at-capacity", "false");
    expect(strip.textContent).toMatch(/active jobs: 0 \/ 6 limit/i);
    expect(strip.textContent).toMatch(/can claim 6 more/i);
    // And says what does NOT count, because "delivered still blocks me" is the
    // wrong mental model to let an editor form.
    expect(strip.textContent).toMatch(/delivered jobs don't count/i);
  });

  it("at the limit, EVERY Accept control is disabled and carries the reason", () => {
    renderBoard({ queue: AT_CAPACITY_QUEUE, onClaim: async () => ({ ok: true }) });

    const strip = screen.getByTestId("editor-capacity-strip");
    expect(strip).toHaveAttribute("data-at-capacity", "true");
    expect(strip.textContent).toMatch(/reached your 6-job limit/i);

    const buttons = screen.getAllByTestId("editor-claim-button");
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) {
      expect(b).toBeDisabled();
      expect(b).toHaveAttribute("data-disabled-reason", "AT_CAPACITY");
    }
  });

  it("⚠️ the SAME claimed list with headroom leaves the controls ENABLED", () => {
    // The ONLY difference between this render and the one above is the server's
    // `capacity`. If the board derived the cap locally, both would look the same.
    expect(AT_CAPACITY_QUEUE.claimed).toEqual(POPULATED_QUEUE.claimed);
    renderBoard({ onClaim: async () => ({ ok: true }) });
    for (const b of screen.getAllByTestId("editor-claim-button")) {
      expect(b).not.toBeDisabled();
    }
  });

  it("every capped row explains itself, rather than leaving a dead button", () => {
    renderBoard({ queue: AT_CAPACITY_QUEUE, onClaim: async () => ({ ok: true }) });
    const notes = screen.getAllByTestId("editor-claim-capped");
    expect(notes.length).toBe(AT_CAPACITY_QUEUE.available.length);
    expect(notes[0].textContent).toMatch(/current active work: 6; limit: 6/i);
  });

  it("a 429 from the server renders as the CAP, not as the 409 race and not as an error", async () => {
    // The three outcomes are three different messages. Rendering a hard limit as
    // "another editor got there first" is a lie an editor acts on — they'd try
    // the next row, and the next.
    const onRefresh = vi.fn();
    renderBoard({
      onRefresh,
      onClaim: async () => ({
        ok: false,
        status: 429,
        reason: "AT_CAPACITY",
        activeClaims: 6,
        maxActiveClaims: 6,
        error: "You're already working on 6 jobs.",
      }),
    });

    fireEvent.click(screen.getAllByTestId("editor-claim-button")[0]);

    await waitFor(() => {
      expect(screen.getByTestId("editor-claim-refused-cap")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("editor-claim-lost")).toBeNull();
    expect(screen.queryByTestId("editor-row-error")).toBeNull();
    // A stale local view is how we got the 429 at all, so re-read the server.
    expect(onRefresh).toHaveBeenCalled();
  });

  it("⚠️ a payload with NO capacity fails CLOSED", () => {
    // An old cached response or a partial failure must not hand out a seventh
    // job. Refusing a claim the server would have allowed costs one refresh;
    // allowing one it would have refused is unrecoverable.
    const { capacity: _dropped, ...noCapacity } = POPULATED_QUEUE;
    void _dropped;
    renderBoard({
      queue: noCapacity as typeof POPULATED_QUEUE,
      onClaim: async () => ({ ok: true }),
    });
    expect(screen.getByTestId("editor-capacity-strip")).toHaveAttribute(
      "data-at-capacity",
      "true",
    );
    for (const b of screen.getAllByTestId("editor-claim-button")) {
      expect(b).toBeDisabled();
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * "WHEN HAS THE CREATOR GOT THIS SCHEDULED, AND HOW LONG HAVE I GOT?"
 * (owner, 2026-08-08).
 *
 * The two clocks — the delivery SLA and the creator's post time — can disagree, and
 * the disagreement is the interesting case. These assert the RENDERED SENTENCE,
 * not a class name, because "shows the scheduled time" and "shows the RIGHT
 * scheduled time in a form an editor in another country can read" are different
 * claims.
 */
describe("the creator's scheduled time and the binding deadline", () => {
  it("shows the post time on an UNCLAIMED job, so an editor can judge before spending a slot", () => {
    renderBoard();
    const lines = screen.getAllByTestId("editor-scheduled-time");
    const set = lines.filter((l) => l.getAttribute("data-scheduled") === "set");
    expect(set.length).toBeGreaterThan(0);
    // RE-EXPRESSED 2026-08-27 for the chip that replaced the sentence. Owner:
    // *"this is way too wordy no one is going to read this"*. Same two claims:
    // the instant is shown, and so is the arithmetic on it.
    expect(set[0].textContent).toMatch(/posts/i);
    expect(set[0].textContent).toMatch(/\bin \d+[dhm]/i);
  });

  it("⚠️ NO scheduled time renders as that, never as a missing or defaulted clock", () => {
    renderBoard();
    const none = screen
      .getAllByTestId("editor-scheduled-time")
      .filter((l) => l.getAttribute("data-scheduled") === "none");
    // Most requests have no planner row at all — the standalone-board flow mints
    // one later — so this is the COMMON case, not an edge case.
    expect(none.length).toBeGreaterThan(0);
    // RE-EXPRESSED 2026-08-27: "No scheduled post time yet: the creator hasn't
    // picked one." shrank to "No post time yet". Same fact, half the words.
    expect(none[0].textContent).toMatch(/no post time yet/i);
    expect(none[0].textContent).not.toMatch(/invalid date|nan|1970/i);
  });

  it("names the timezone, so a shared inbox or a colleague abroad cannot misread it", () => {
    renderBoard();
    const set = screen
      .getAllByTestId("editor-scheduled-time")
      .find((l) => l.getAttribute("data-scheduled") === "set")!;
    // A bare "2:00 PM" is only unambiguous to someone who already knows which
    // zone rendered it — the wrong assumption for a marketplace whose editors
    // and creators are in different countries by design.
    expect(set.textContent).toMatch(/[A-Z]{2,5}(\+|-)?\d*\b|GMT|UTC/);
  });

  it("when the creator's time is TIGHTER than the SLA, the row says the post time binds", () => {
    // A claimed row — so it renders through the queue page's panel now.
    renderClaimedPanel();
    const binding = screen.getByTestId("editor-binding-deadline");
    expect(binding).toHaveAttribute("data-binding", "SCHEDULED");
    // RE-EXPRESSED 2026-08-27. The two-sentence paragraph ("The creator's post
    // time comes first: aim for that, not the delivery deadline. Land it late
    // and the post is held rather than published late.") is now a five-word
    // suffix on the post-time chip. The CLAIM is unchanged: aim at the post
    // time, not the SLA.
    expect(binding.textContent).toMatch(/beat this, not the deadline/i);
  });

  it("⚠️ a PASSED post time says HELD, never 'expired' — the job is still worth finishing", () => {
    // r5 carries the passed post time, and it is a CLAIMED row.
    renderClaimedPanel({ rows: MY_CLAIMED });
    const past = screen
      .getAllByTestId("editor-scheduled-time")
      .find((l) => /passed/i.test(l.textContent ?? ""));
    expect(past).toBeTruthy();
    // RE-EXPRESSED 2026-08-27 for the chip. The edit gates HOLD the post rather
    // than publishing late, and the creator re-times it, so the word "held"
    // survives the cut verbatim — "expired" would make an editor abandon
    // recoverable work, which is the whole reason this test exists.
    expect(past!.textContent).toMatch(/post held/i);
    expect(past!.textContent).not.toMatch(/expired|useless|too late/i);
  });

  it("does not claim a binding conflict when the SLA is the tighter clock", () => {
    // r5 is past due on the SLA AND past its post time; r4 is the divergence
    // case. Only genuine "schedule sooner than SLA" rows carry the banner.
    renderBoard({ queue: DELIVERED_ONLY_QUEUE });
    expect(screen.queryByTestId("editor-binding-deadline")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("owner 2026-10-23 - the pay chip is dollars, never credits", () => {
  it("shows 'For Ripple-paid work: $X.XX' on an open job, with no credits wording", () => {
    const { container } = renderBoard();
    const chips = screen.getAllByText(/^For Ripple-paid work: \$\d+\.\d{2}$/);
    expect(chips.length).toBeGreaterThan(0);
    expect(container.textContent ?? "").not.toMatch(/credits? earned|\d credits/i);
  });
});
