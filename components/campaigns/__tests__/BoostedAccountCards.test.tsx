// @vitest-environment jsdom
/**
 * The partner-rail social connection section on a UGC Deal page.
 *
 * Owner, 2026-08-27, three instructions about this one section:
 *   · *"the social media connection on the page should show book meeting on
 *     each social media platform card"*
 *   · *"the social media platform cards sohuld be there"*  (said twice)
 *   · *"but it shoudl be different looking for boosted"*
 *
 * So: FOUR cards, a "Book meeting" action on each, and a treatment that cannot
 * be mistaken for the self-serve grid. And no dead link when the booking URL is
 * unset — an unset URL means the gate is ABSENT, not broken.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import { BoostedAccountCards } from "@/components/campaigns/BoostedAccountCards";

const BOOKING_URL = "https://calendar.app.google/qxYquvptmbEYugkJA";

function installFetch(bookingUrl: string | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ bookingUrl }),
    })) as unknown as typeof fetch,
  );
}

beforeEach(() => {
  installFetch(BOOKING_URL);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("BoostedAccountCards", () => {
  it("renders all four platform cards, in the self-serve grid's order", async () => {
    render(<BoostedAccountCards accounts={[]} pending={false} />);

    const wrapper = await screen.findByTestId("boosted-accounts-cards");
    expect(Array.from(wrapper.querySelectorAll("h3")).map((h) => h.textContent)).toEqual([
      "Instagram",
      "TikTok",
      "YouTube",
      "Facebook",
    ]);
  });

  it("puts Book meeting on EVERY card, pointing at the booking calendar", async () => {
    render(<BoostedAccountCards accounts={[]} pending />);

    await waitFor(() =>
      expect(screen.getAllByRole("link", { name: /book meeting/i })).toHaveLength(4),
    );
    for (const link of screen.getAllByRole("link", { name: /book meeting/i })) {
      expect(link.getAttribute("href")).toBe(BOOKING_URL);
    }
    // ⛔ And never the self-serve action, which the server would refuse.
    expect(screen.queryByRole("button", { name: /^connect$/i })).toBeNull();
  });

  it("renders no dead link when no booking URL is configured", async () => {
    installFetch(null);
    render(<BoostedAccountCards accounts={[]} pending />);

    // The cards still stand — they are the truth about how the deal is run.
    const wrapper = await screen.findByTestId("boosted-accounts-cards");
    expect(wrapper.querySelectorAll("h3")).toHaveLength(4);
    await waitFor(() =>
      expect(screen.queryAllByRole("link", { name: /book meeting/i })).toHaveLength(0),
    );
  });

  it("looks different from the self-serve grid, in the product's own boosted vocabulary", async () => {
    render(<BoostedAccountCards accounts={[]} pending />);

    // The SHARED mark, not a hand-rolled badge (see BoostedMark's docblock).
    expect(await screen.findByTestId("boosted-mark")).toBeTruthy();
    // The structural channel: a Klein edge on each card, which survives
    // greyscale and a colour-blind read.
    const card = screen.getByTestId("boosted-account-card-instagram");
    expect(card.className).toContain("border-l-[var(--color-primary)]");
    // The word channel.
    expect(screen.getAllByText(/^Partner run$/)).toHaveLength(4);
  });

  it("shows a partner-attached handle read-only, with no way to detach it", async () => {
    render(
      <BoostedAccountCards
        accounts={[{ platform: "INSTAGRAM", username: "ripple.ugc" }]}
        pending={false}
      />,
    );

    expect(await screen.findByText(/ripple\.ugc/)).toBeTruthy();
    // `refuseAdminControlledCampaignWrite` refuses a creator detaching this,
    // so the UI must not offer it.
    expect(screen.queryByRole("button", { name: /disconnect/i })).toBeNull();
  });
});
