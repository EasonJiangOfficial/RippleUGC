// @vitest-environment jsdom
/**
 * The partner-rail social connection section on a UGC Deal page.
 *
 * Owner, 2026-08-27, about this one section:
 *   · *"the social media platform cards sohuld be there"*  (said twice)
 *   · *"but it shoudl be different looking for boosted"*
 *
 * So: FOUR cards, and a treatment that cannot be mistaken for the self-serve
 * grid.
 *
 * ⛳ AND THE PER-CARD BUTTON IS GONE (owner, 2026-09-01: *"move book meeting
 * button to only one place on the card"*, superseding the same owner's
 * 2026-08-27 *"show book meeting on each social media platform card"*). The
 * deal has ONE booking action and it lives in `BoostCampaignPanel`, which the
 * deal page now renders in the SAME card directly above this grid. These tests
 * assert the new rule in both directions: no booking link anywhere in here,
 * AND the meaning that link used to carry — "the partner has not connected
 * this one yet, they do it on the call" — still on screen for a platform with
 * nothing attached.
 *
 * ⛔ AND NO NETWORK CALL AT ALL. This component used to fetch
 * `/api/creator/partner-call` solely to source that href. `fetch` is left
 * UNSTUBBED on purpose below: a component that calls it would blow up here,
 * which is the cheapest guard against the fetch creeping back.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import { BoostedAccountCards } from "@/components/campaigns/BoostedAccountCards";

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

  it("offers NO booking action of its own — the deal has exactly one, and it is not here", async () => {
    render(<BoostedAccountCards accounts={[]} pending />);

    await screen.findByTestId("boosted-accounts-cards");
    // ⛳ Owner, 2026-09-01: one booking button per DEAL, not one per platform.
    expect(screen.queryAllByRole("link", { name: /book/i })).toHaveLength(0);
    // ⛔ And never the self-serve action, which the server would refuse.
    expect(screen.queryByRole("button", { name: /^connect$/i })).toBeNull();
    // Nothing here is a control at all any more.
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("makes no network call — the booking URL is not this component's business", async () => {
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy as unknown as typeof fetch);

    render(<BoostedAccountCards accounts={[]} pending />);
    await screen.findByTestId("boosted-accounts-cards");
    await waitFor(() => expect(spy).not.toHaveBeenCalled());
  });

  it("a platform with nothing connected still says who connects it and when", async () => {
    render(
      <BoostedAccountCards
        accounts={[{ platform: "INSTAGRAM", username: "ripple.ugc" }]}
        pending={false}
      />,
    );

    // Losing the button must not lose the meaning: the empty card keeps the
    // sentence AND gains a dashed slot where the handle will appear, so the
    // state reads structurally too.
    const empty = await screen.findByTestId("boosted-account-empty-facebook");
    expect(empty.textContent?.replace(/\s+/g, " ")).toContain(
      "A Ripple partner connects your Facebook account on the setup call",
    );
    expect(empty.className).toContain("border-dashed");
    // The connected one has a handle instead, and no empty slot.
    expect(screen.queryByTestId("boosted-account-empty-instagram")).toBeNull();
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
