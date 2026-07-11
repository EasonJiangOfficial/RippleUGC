// @vitest-environment jsdom
/**
 * BrandFeedbackCard — the creator-facing rejection feedback on the post
 * detail page (Auto Feedback).
 *
 * Covers: renders the brand's reason for a REJECTED post, the explicit
 * "No reason provided" fallback, hidden entirely for any non-REJECTED status,
 * and the who/when byline (only when the latest decision actually IS the
 * rejection — a stale APPROVED record is never attributed).
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { BrandFeedbackCard } from "@/components/posts/BrandFeedbackCard";

describe("BrandFeedbackCard", () => {
  it("renders the reason for a REJECTED post", () => {
    render(
      <BrandFeedbackCard
        status="REJECTED"
        rejectionReason={"Too dark —\nplease re-shoot"}
        isBrandSponsored={true}
      />,
    );
    expect(screen.getByTestId("brand-feedback-card")).toBeTruthy();
    expect(screen.getByText("Brand feedback")).toBeTruthy();
    expect(
      screen.getByText((_, el) => el?.textContent === "Too dark —\nplease re-shoot"),
    ).toBeTruthy();
  });

  it("shows 'No reason provided' when the reason is null", () => {
    render(<BrandFeedbackCard status="REJECTED" rejectionReason={null} />);
    expect(screen.getByText("No reason provided")).toBeTruthy();
  });

  it("fails closed to the 'Ripple team feedback' heading when isBrandSponsored is omitted (never assumes brand)", () => {
    render(<BrandFeedbackCard status="REJECTED" rejectionReason="r" />);
    expect(screen.getByText("Ripple team feedback")).toBeTruthy();
    expect(screen.queryByText("Brand feedback")).toBeNull();
  });

  it("shows 'Ripple team feedback' (never 'Brand feedback') for a NON-brand-sponsored post", () => {
    // An Ultra creator's own / community post is reviewed by the Ripple team (VA).
    render(
      <BrandFeedbackCard
        status="REJECTED"
        rejectionReason="Trim the intro"
        isBrandSponsored={false}
      />,
    );
    expect(screen.getByText("Ripple team feedback")).toBeTruthy();
    expect(screen.queryByText("Brand feedback")).toBeNull();
    // The reason still renders — only the heading changed.
    expect(screen.getByText("Trim the intro")).toBeTruthy();
  });

  it("keeps 'Brand feedback' when isBrandSponsored is explicitly true", () => {
    render(
      <BrandFeedbackCard
        status="REJECTED"
        rejectionReason="r"
        isBrandSponsored={true}
      />,
    );
    expect(screen.getByText("Brand feedback")).toBeTruthy();
    expect(screen.queryByText("Ripple team feedback")).toBeNull();
  });

  it("is hidden for every non-REJECTED status", () => {
    for (const status of [
      "SCHEDULED",
      "PENDING_APPROVAL",
      "PUBLISHED",
      "FAILED",
      "CANCELLED",
    ]) {
      const { unmount } = render(
        <BrandFeedbackCard status={status} rejectionReason="lingering reason" />,
      );
      expect(screen.queryByTestId("brand-feedback-card")).toBeNull();
      unmount();
    }
  });

  it("renders who/when from a REJECTED decision record", () => {
    render(
      <BrandFeedbackCard
        status="REJECTED"
        rejectionReason="Wrong hashtag"
        decision={{
          status: "REJECTED",
          decidedByName: "Acme Brand",
          decidedAt: "2026-06-01T15:30:00.000Z",
        }}
      />,
    );
    const byline = screen.getByTestId("brand-feedback-byline");
    expect(byline.textContent).toContain("Rejected by Acme Brand");
    expect(byline.textContent).toContain("2026");
  });

  it("omits the byline when there is no decision record (pure on-site reject)", () => {
    render(<BrandFeedbackCard status="REJECTED" rejectionReason="r" decision={null} />);
    expect(screen.queryByTestId("brand-feedback-byline")).toBeNull();
  });

  it("never attributes a stale APPROVED record", () => {
    render(
      <BrandFeedbackCard
        status="REJECTED"
        rejectionReason="r"
        decision={{
          status: "APPROVED",
          decidedByName: "Old Approver",
          decidedAt: "2026-05-01T00:00:00.000Z",
        }}
      />,
    );
    expect(screen.queryByTestId("brand-feedback-byline")).toBeNull();
    expect(screen.queryByText(/Old Approver/)).toBeNull();
  });

  it("survives an unparseable decidedAt (shows the name, drops the date)", () => {
    render(
      <BrandFeedbackCard
        status="REJECTED"
        rejectionReason="r"
        decision={{
          status: "REJECTED",
          decidedByName: "Acme",
          decidedAt: "garbage-date",
        }}
      />,
    );
    const byline = screen.getByTestId("brand-feedback-byline");
    expect(byline.textContent).toBe("Rejected by Acme");
  });
});
