// @vitest-environment jsdom
/**
 * THE CARD AND THE SLIDE-OUT SAY THE SAME WORD.
 *
 * Owner, 2026-08-28, with two screenshots of ONE job taken in one moment:
 * *"The component says 'delivered' while the slide out says 'in progress'. Why
 * do these contradict each other? All this UI looks inconsistent."*
 *
 * The card was right — that row is `status = DELIVERED` with `deliveredAt`
 * set. The slide-out was wrong, and not because it disagreed about the data:
 * it never asked about the status at all. It picked a deadline pill on
 * `status === "AVAILABLE" ? claim : deliver`, handed the finished job the
 * DELIVERY clock, found that clock already cleared, and printed the
 * countdown's honest label for a null clock — "In progress".
 *
 * These tests compare the two surfaces' RENDERED TEXT rather than asserting a
 * string either one happens to contain. An assertion that both say "Delivered"
 * would keep passing if a later change made one of them say
 * "Delivered Aug 27" and the other "Delivered"; comparing them to each other
 * and to `statusChipLabel()` cannot.
 *
 * ⚠️ NO STATUS WORDING IS TYPED INTO THIS FILE. Every expectation reads the
 * shared meta, so a deliberate re-wording moves one table and this suite
 * follows — while a SECOND wording anywhere still fails.
 * `__tests__/editor-request-status-single-source.guard.test.ts` is the
 * structural half of the same rule.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  EditorClaimedJobsPanel,
  EditorDeliveredJobsPanel,
  EditorMarketplaceBoard,
} from "@/components/editor/EditorMarketplaceBoard";
import {
  EDITOR_REQUEST_STATE_META,
  statusChipLabel,
} from "@/lib/editor/editor-request-state-meta";
import {
  CLAIMED_ONLY_QUEUE,
  MY_DELIVERED,
  NOW,
  POPULATED_QUEUE,
} from "@/e2e/visual/fixtures/editor-marketplace";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

// The slide-out mounts a player and a performance block that fetch on their
// own. Neither is under test; one inert stub keeps their failures handled and
// out of teardown (the `Errors 1 error` class that exits 1 with zero failures).
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
});
afterEach(() => vi.unstubAllGlobals());

/** The countdown label a null clock produces — the exact words the owner saw
 *  on a delivered job. Written here as the thing that must NOT appear. */
const IN_PROGRESS = /in progress/i;

// ═══════════════════════════════════════════════════════════════════════════
describe("the owner's report: one delivered job, two surfaces", () => {
  const job = MY_DELIVERED[0];

  it("the card chip and the slide-out chip print IDENTICAL text", () => {
    render(<EditorDeliveredJobsPanel rows={MY_DELIVERED} now={NOW} />);

    const card = screen.getAllByTestId("editor-delivered-badge")[0];
    fireEvent.click(screen.getAllByTestId("editor-open-delivered")[0]);
    const slideout = screen.getByTestId("editor-slideout-status");

    const expected = statusChipLabel(job);
    expect(card.textContent?.trim()).toBe(expected);
    expect(slideout.textContent?.trim()).toBe(expected);
    // The contract, stated as the owner would: the same job, the same word.
    expect(card.textContent?.trim()).toBe(slideout.textContent?.trim());
  });

  it("the chip names the state AND the day it came back", () => {
    render(<EditorDeliveredJobsPanel rows={MY_DELIVERED} now={NOW} />);
    const card = screen.getAllByTestId("editor-delivered-badge")[0];
    expect(card.textContent).toContain(
      EDITOR_REQUEST_STATE_META.DELIVERED.label,
    );
    expect(card.getAttribute("data-status")).toBe("DELIVERED");
    // A dated suffix, not a second wording — one string built once.
    expect(statusChipLabel(job)).toMatch(
      new RegExp(`^${EDITOR_REQUEST_STATE_META.DELIVERED.label} .+`),
    );
  });

  it("NOTHING on the delivered slide-out says 'in progress'", () => {
    render(<EditorDeliveredJobsPanel rows={MY_DELIVERED} now={NOW} />);
    fireEvent.click(screen.getAllByTestId("editor-open-delivered")[0]);

    const slideout = screen.getByTestId("editor-job-slideout");
    expect(slideout.textContent ?? "").not.toMatch(IN_PROGRESS);
  });

  it("renders NO countdown at all on a finished job — the clock is over", () => {
    render(<EditorDeliveredJobsPanel rows={MY_DELIVERED} now={NOW} />);
    fireEvent.click(screen.getAllByTestId("editor-open-delivered")[0]);

    // Both ids, because the old binary reached for the delivery one.
    expect(screen.queryByTestId("editor-slideout-delivery-deadline")).toBeNull();
    expect(screen.queryByTestId("editor-slideout-claim-deadline")).toBeNull();
    expect(EDITOR_REQUEST_STATE_META.DELIVERED.live).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("fixing the delivered label did not break the live ones", () => {
  it("a CLAIMED job still gets its delivery countdown, beside its state", () => {
    render(
      <EditorClaimedJobsPanel
        rows={CLAIMED_ONLY_QUEUE.claimed}
        capacity={CLAIMED_ONLY_QUEUE.capacity}
        now={NOW}
      />,
    );
    fireEvent.click(screen.getAllByTestId("editor-open-job")[0]);

    const status = screen.getByTestId("editor-slideout-status");
    expect(status.textContent?.trim()).toBe(
      EDITOR_REQUEST_STATE_META.CLAIMED.label,
    );
    expect(status.getAttribute("data-status")).toBe("CLAIMED");
    // The clock a claimed job runs against is still drawn, and it is the
    // DELIVERY one — `live` gates whether a countdown appears, never which.
    expect(screen.getByTestId("editor-slideout-delivery-deadline")).toBeTruthy();
    expect(screen.queryByTestId("editor-slideout-claim-deadline")).toBeNull();
  });

  it("an AVAILABLE job still gets its claim countdown, beside its state", () => {
    render(<EditorMarketplaceBoard queue={POPULATED_QUEUE} now={NOW} />);
    fireEvent.click(screen.getAllByTestId("editor-open-job")[0]);

    const status = screen.getByTestId("editor-slideout-status");
    expect(status.textContent?.trim()).toBe(
      EDITOR_REQUEST_STATE_META.AVAILABLE.label,
    );
    expect(screen.getByTestId("editor-slideout-claim-deadline")).toBeTruthy();
    expect(screen.queryByTestId("editor-slideout-delivery-deadline")).toBeNull();
  });

  it("Q14's two lapsed outcomes still tell two different stories", () => {
    render(<EditorMarketplaceBoard queue={POPULATED_QUEUE} now={NOW} />);
    const badges = screen.getAllByTestId("editor-lapse-badge");
    const byReason = new Map(
      badges.map((b) => [b.getAttribute("data-lapse-reason"), b.textContent?.trim()]),
    );

    expect(byReason.get("CLAIM_TIMEOUT")).toBe(
      EDITOR_REQUEST_STATE_META.CLAIM_TIMEOUT.label,
    );
    expect(byReason.get("DELIVERY_TIMEOUT")).toBe(
      EDITOR_REQUEST_STATE_META.DELIVERY_TIMEOUT.label,
    );
    // Different WORDS, not merely different colours — the contract the
    // marketplace-board suite has held since Q14 shipped.
    expect(byReason.get("CLAIM_TIMEOUT")).not.toBe(
      byReason.get("DELIVERY_TIMEOUT"),
    );
  });
});
