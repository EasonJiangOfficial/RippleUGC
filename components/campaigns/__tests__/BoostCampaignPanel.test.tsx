// @vitest-environment jsdom
/**
 * BoostCampaignPanel — the ONLY control in the product that turns boosting on.
 *
 * ═══ WHY THESE ASSERTIONS AND NOT "IT RENDERS" ═════════════════════════════
 * A boosted campaign is the only RECURRING charge in the product. The four
 * facts below are each a support ticket if the creator discovers them AFTER
 * pressing the button, so each one is pinned rather than trusted to copy:
 *
 *   1. THE PANEL SAYS WHETHER THIS ONE IS FREE, and how much inclusion is left.
 *   2. A PAID BOOST IS TWO-STEP. One stray tap must not be a 50-credit charge,
 *      so the first press only reveals the confirmation — asserted by the
 *      ABSENCE of a POST, not merely by the presence of copy.
 *   3. THE CONFIRM STEP SAYS IT RECURS. "50 now and 50 every month" is the
 *      fact most likely to be missed.
 *   4. TURNING IT OFF SAYS THE MONTH IS NOT REFUNDED, where it is actionable.
 *
 * Plus the two silences: an INELIGIBLE plan is told why rather than shown a
 * dead button, and a campaign where boosting cannot work (the unapplied
 * migration; a joined replica) renders NOTHING — an affordance that cannot work
 * is worse than no affordance.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

import {
  BoostCampaignPanel,
  type BoostPreviewWire,
} from "@/components/campaigns/BoostCampaignPanel";

vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

function preview(over: Partial<BoostPreviewWire> = {}): BoostPreviewWire {
  return {
    available: true,
    eligible: true,
    campaignId: "c1",
    boosted: false,
    boostedAt: null,
    activeCount: 0,
    entitledCount: 3,
    remainingIncluded: 3,
    ceilingCount: 3,
    chargeCredits: 0,
    recurringCredits: 0,
    cycleKey: "2026-07-15",
    nextChargeAt: "2026-08-15T00:00:00.000Z",
    balanceCredits: 100,
    shortfallCredits: 0,
    blockedReason: null,
    ...over,
  };
}

const fetchMock = vi.fn();

/**
 * ⛳ THE BOOST OFFER IS OPT-IN ON A NORMAL DEAL (owner, 2026-08-26).
 *
 * Owner: *"why is booking showing up on normal campaigns, it should only be on
 * boosted campaigns"*. A card headed "Normal posting" was printing the BOOSTED
 * benefits and a "book a partner call" CTA — sentences that are false of a deal
 * posting through the API. The boost material now sits behind an explicit
 * "Boost this UGC Deal" button.
 *
 * Every case below is about what is BEHIND that button, so the helper opens it
 * and each case still asserts exactly what it always did. The gate itself is
 * pinned by its own case ("nothing about boosting shows until asked"), so the
 * opt-in cannot be removed without a test saying so.
 *
 * No-ops on a BOOSTED deal, which renders its own section and no opt-in.
 */
async function openBoostOffer(): Promise<void> {
  // Wait for the fetch to resolve before querying, so a missing button means
  // "this preview has no opt-in", never "the panel had not rendered yet".
  //
  // Tolerant on purpose: two cases assert the panel renders NOTHING AT ALL (an
  // undeployed fulfilment migration, and a joined replica). There is no header
  // to wait for there, and that is the assertion, not a failure — so a timeout
  // here must not become their error message.
  try {
    await screen.findByText("Fulfilment");
  } catch {
    return;
  }
  const btn = screen.queryByTestId("boost-offer-open");
  if (btn) fireEvent.click(btn);
}

/**
 * ⛳ OPEN AN `InfoTip` (owner, 2026-08-31: *"this is too much text, redesign
 * this to express it in i icons or ui somewhere or simplify it into a few
 * words"*).
 *
 * Three paragraphs of this panel moved behind `components/ui/InfoTip.tsx`, so
 * the assertions on them moved from "is this text on screen" to "is this text
 * ONE deliberate interaction away". That is the point of the change and the
 * reason these cases were rewritten rather than deleted: the sentences are
 * still pinned, exactly, they are just no longer printed.
 *
 * The trigger is a real <button>, which is what makes this testable at all —
 * and what makes the tip reachable by keyboard and by tap for a creator.
 */
async function openTip(testId: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByTestId(`${testId}-trigger`));
  return screen.findByTestId(testId);
}

async function mountWith(p: BoostPreviewWire) {
  fetchMock.mockImplementation(async (_url: string, init?: { method?: string }) => {
    if (!init?.method || init.method === "GET") {
      return { ok: true, json: async () => p };
    }
    return { ok: true, json: async () => ({ ok: true }) };
  });
  const rendered = render(<BoostCampaignPanel campaignId="c1" />);
  await openBoostOffer();
  return rendered;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("what the creator is told before they confirm", () => {
  it("says the boost is INCLUDED while the plan has room, and how much is left", async () => {
    await mountWith(preview({ remainingIncluded: 2, entitledCount: 3 }));

    const quote = await screen.findByTestId("boost-quote");
    expect(quote.textContent).toMatch(/included/i);
    expect(quote.textContent).toContain("2 of 3");
    expect(screen.getByRole("button", { name: /included/i })).toBeTruthy();
  });

  it("⛔ AT THE CAP IT NAMES MAX, NOT A PRICE (owner, 2026-08-31)", async () => {
    // ⬅️ INVERTED. This test used to assert the panel quoted "50 credits now
    // and 50 every month". Owner, verbatim: *"For Pro Yeah limited to three
    // boosted campaigns. Once they meet the three, then obviously make them
    // upgrade to max, which is unlimited boosted campaigns."* So a creator at
    // three is told to upgrade, and there is no price on this screen at all.
    await mountWith(
      preview({
        activeCount: 3,
        entitledCount: 3,
        remainingIncluded: 0,
        ceilingCount: 3,
        blockedReason: "PLAN_BOOST_CAP",
      }),
    );

    const cap = await screen.findByTestId("boost-plan-cap");
    expect(cap.textContent).toContain("3");
    expect(cap.textContent).toMatch(/upgrade to max/i);
    expect(cap.textContent).not.toMatch(/credit/i);
    // …and a real link, not a sentence naming a plan with nothing to press.
    expect(screen.getByTestId("boost-plan-cap-upgrade")).toBeTruthy();
    // The paid-boost offer is NOT rendered beside it.
    expect(screen.queryByTestId("boost-quote")).toBeNull();
  });

  it("shows how much of the inclusion is used", async () => {
    await mountWith(preview({ activeCount: 3, entitledCount: 3, remainingIncluded: 0 }));

    expect(await screen.findByText("Included used")).toBeTruthy();
    expect(screen.getByTestId("boost-included-used").textContent).toBe("3 of 3");
  });

  it("⛔ AN UNLIMITED INCLUSION READS \"Unlimited\" — never \"3 of Infinity\", never \"3 of null\"", async () => {
    // `Infinity` does not survive JSON: the server maps it to `null` and this
    // panel must read `null` as UNLIMITED rather than as zero or unknown.
    //
    // ⬅️ RE-POINTED 2026-08-31. This was headed "ON MAX". MAX's INCLUSION is a
    // plain 3 now (owner: *"3 boosted ugc deals are included in the
    // subscription"*) and takes the COUNTED branch, asserted directly above as
    // "3 of 3". An unlimited inclusion is ADMIN-shaped — but it is still a
    // wire shape this panel must render, so the case stays.
    await mountWith(
      preview({ activeCount: 3, entitledCount: null, remainingIncluded: null }),
    );

    expect(await screen.findByText("Included used")).toBeTruthy();
    const stat = screen.getByTestId("boost-included-used");
    expect(stat.textContent).toBe("Unlimited");
    expect(stat.textContent).not.toContain("Infinity");
    expect(stat.textContent).not.toContain("null");
    expect(stat.textContent).not.toContain("0");
    const quote = screen.getByTestId("boost-quote");
    expect(quote.textContent).toMatch(/your plan includes unlimited boosted UGC Deals/i);
  });
});

describe("⛳ BOOSTING IS TWO-STEP — one stray tap is not an irreversible flip", () => {
  // ⬅️ RE-POINTED 2026-08-31. This block was headed "A PAID BOOST IS TWO-STEP
  // — one stray tap is not 50 credits". Nothing is charged any more (owner:
  // past the included three the answer is Max, not a price), so the reason for
  // the friction moved rather than left: boosting is ONE-WAY for a creator
  // (owner, 2026-08-26), and an irreversible flip is precisely what must not
  // happen on a single tap. The step itself is still pinned here.
  it("the first press only reveals the confirmation; it does NOT write", async () => {
    await mountWith(preview({ activeCount: 1 }));

    fireEvent.click(await screen.findByRole("button", { name: /Boost this UGC Deal: included/i }));

    const confirm = await screen.findByTestId("boost-confirm-copy");
    expect(confirm.textContent).toMatch(/nothing is charged/i);
    // Asserted by the ABSENCE of a write, not by the presence of copy.
    expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "POST")).toHaveLength(0);
  });

  it("the confirmation says plainly that nothing is charged", async () => {
    // ⬅️ REPLACES "says the month is not refunded if they turn it off later".
    // A creator cannot turn it off at all, and no month was paid for.
    await mountWith(preview({ activeCount: 1 }));

    fireEvent.click(await screen.findByRole("button", { name: /Boost this UGC Deal: included/i }));

    const confirm = await screen.findByTestId("boost-confirm-copy");
    expect(confirm.textContent).toMatch(/nothing is charged/i);
    expect(confirm.textContent).not.toMatch(/\d+ credits/i);
  });

  // ⛳⛳ THE IRREVERSIBILITY LINE IS NEVER BEHIND A HOVER *BEFORE* THE ACT.
  // The 2026-08-31 rewrite pulled three explanatory paragraphs off this panel
  // and into `i` tips. This one sentence went the other way as well: onto the
  // confirm step, in plain sight, because this is the last screen on which a
  // creator can still decline. A consequence a creator may need BEFORE they
  // act is not a tooltip.
  it("the confirmation says, on screen, that boosting cannot be reversed", async () => {
    await mountWith(preview({ activeCount: 1 }));

    fireEvent.click(await screen.findByRole("button", { name: /Boost this UGC Deal: included/i }));

    const confirm = await screen.findByTestId("boost-confirm-copy");
    expect(confirm.textContent).toMatch(/cannot be switched back to normal/i);
  });

  it("confirming POSTs", async () => {
    await mountWith(preview({ activeCount: 1 }));

    fireEvent.click(await screen.findByRole("button", { name: /Boost this UGC Deal: included/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Boost this UGC Deal$/ }));

    await waitFor(() =>
      expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "POST")).toHaveLength(1),
    );
  });

  it("⛔ AN INCLUDED BOOST IS TWO-STEP TOO — the friction follows the ONE-WAY flip", async () => {
    // ⬅️ INVERTED 2026-08-31. This test used to assert a free boost was
    // ONE-step ("the friction is attached to the CHARGE, not the feature").
    // There is no charge left to attach it to, and the consequence that
    // remains is worse than a price: the creator cannot undo it.
    await mountWith(preview({ remainingIncluded: 3 }));

    fireEvent.click(await screen.findByRole("button", { name: /Boost this UGC Deal: included/i }));

    expect(await screen.findByTestId("boost-confirm-copy")).toBeTruthy();
    expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "POST")).toHaveLength(0);
  });
});

describe("boosting is ONE-WAY for a creator", () => {
  // 2026-08-14: the copy this asserts on was rewritten. It used to say the
  // campaign "keeps running on the partner rail until it ends" — which read
  // as though the WHOLE campaign stayed boosted for the rest of the period.
  // The driver (`unboostCampaign`, lib/plan/boosted-campaign-billing.ts)
  // actually flips `fulfilment` to NORMAL immediately: only posts ALREADY
  // handed off to the partner are unaffected, new/pending posts re-resolve
  // to the free API rail right away. See that module's "WHAT HAPPENS TO
  // PREMIUM POSTS ALREADY SCHEDULED" section. The connected-account claim is
  // asserted against `lib/plan/__tests__/boosted-unboost-leaves-accounts-alone.test.ts`,
  // which proves the driver performs no ConnectedAccount write at all.
  // ⛔ RE-EXPRESSED 2026-08-26, not deleted. These two used to pin the
  // two-step turn-off confirm and the DELETE it sent. Owner, verbatim: *"and
  // for the boosted campaigns you shouldnt be able to revert it to normal"*.
  // The affordance is gone, so the invariant is now the opposite one: this
  // panel offers no way off the rail and never issues a DELETE.
  // ⛳⛳ WHERE THE ONE-WAY LINE LIVES NOW, AND WHY IT IS STILL PINNED HERE
  // (owner, 2026-08-31: *"this is too much text ... simplify it into a few
  // words"*). It was a standalone paragraph at the foot of the card. It is now
  // in two places, and BOTH are asserted:
  //   · the `i` on the BOOSTED badge, below — the line a creator reads to ask
  //     "what is this deal?", so the tip is attached to something they look at
  //     rather than parked on an icon they never visit;
  //   · VISIBLY in `boost-confirm-copy`, asserted in the two-step block above,
  //     which is the one screen where the consequence is still avoidable.
  it("says plainly that boosting cannot be switched back", async () => {
    await mountWith(preview({ boosted: true, activeCount: 1, boostedAt: "2026-07-01T00:00:00.000Z" }));

    const copy = await openTip("boost-one-way-copy");
    expect(copy.textContent).toMatch(/cannot be switched back/i);
    expect(copy.textContent).toMatch(/contact the team/i);
    // "UGC Deal", never "campaign", in user-facing copy.
    expect(copy.textContent).toContain("UGC Deal");
    expect(screen.queryByTestId("unboost-confirm-copy")).toBeNull();
    expect(screen.queryByRole("button", { name: /Turn boosting off/i })).toBeNull();
  });

  it("never issues a DELETE to the boost route from a creator surface", async () => {
    await mountWith(preview({ boosted: true, activeCount: 1 }));
    await screen.findByTestId("boost-one-way-copy-trigger");
    // Click everything the panel offers; none of it may un-boost.
    for (const button of screen.queryAllByRole("button")) fireEvent.click(button);
    await waitFor(() =>
      expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "DELETE")).toHaveLength(0),
    );
  });

  it("a boosted campaign says so, and since when", async () => {
    await mountWith(preview({ boosted: true, activeCount: 1, boostedAt: "2026-07-01T00:00:00.000Z" }));

    // The shared BoostedMark component (components/posts/BoostedMark.tsx) —
    // one visual treatment for "boosted", not a second badge invented here.
    expect(await screen.findByTestId("boosted-mark")).toBeTruthy();
    // ⛳ "Boosted" IS SAID ONCE (owner, 2026-08-31: *"this is too much
    // text"*). The header used to carry it three times in four lines: a
    // Zap-prefixed <h2>, this badge, and "Boosted since Jul 1, 2026". The
    // badge is the heading now and the date stands alone, so the count is
    // pinned rather than trusted to whoever edits the header next.
    expect(screen.getByText(/Since Jul 1, 2026/)).toBeTruthy();
    const header = screen.getByRole("heading", { name: "Boosted" })
      .parentElement as HTMLElement;
    expect(header.textContent?.match(/Boosted/g) ?? []).toHaveLength(1);
  });
});

// ⛳ OWNER 2026-08-27: *"have the booking button always availble on the page"*
// (of the UGC Deal page). The BOOST SALES MATERIAL stays behind the opt-in —
// that was the earlier complaint and "a NORMAL deal says nothing about
// boosting until it is asked to" below still proves it. What is always
// reachable is the plain calendar link, which makes no boosted claim.
describe("the booking calendar is always reachable", () => {
  const BOOKING = "https://calendly.com/swello-ai/onboarding";

  /**
   * ⛳ EVERY STATE STILL REACHES THE CALENDAR. What changed on 2026-09-01 is
   * WHICH control carries it on a BOOSTED deal, not whether one exists.
   *
   * A boosted deal now renders the real button (`boost-partner-call-book`),
   * because it is the only booking control left on that page since the four
   * per-platform ones were removed — so a quiet footnote is no longer enough,
   * and having both would be the duplication the owner asked us to end. Every
   * other state keeps the footnote exactly as before. The third element of
   * each row is the id that must carry it, so this table asserts the SAME
   * property it always did and additionally records where each state puts it.
   */
  const states = [
    [
      "a NORMAL deal, offer not opened",
      { blockedReason: null, partnerCallBookingUrl: BOOKING },
      "boost-booking-link",
    ],
    [
      "a deal blocked on the partner call",
      {
        blockedReason: "PARTNER_CALL_REQUIRED",
        partnerCallRequired: true,
        partnerCallBookingUrl: BOOKING,
      },
      "boost-booking-link",
    ],
    [
      "a deal that is ALREADY boosted",
      { boosted: true, activeCount: 1, blockedReason: null, partnerCallBookingUrl: BOOKING },
      "boost-partner-call-book",
    ],
    [
      "an INELIGIBLE plan",
      { eligible: false, blockedReason: "PLAN_NOT_ELIGIBLE", partnerCallBookingUrl: BOOKING },
      "boost-booking-link",
    ],
  ] as const;

  for (const [name, over, testId] of states) {
    it(`is present on ${name}`, async () => {
      fetchMock.mockResolvedValue({ ok: true, json: async () => preview(over) });
      render(<BoostCampaignPanel campaignId="c1" />);

      const link = await screen.findByTestId(testId);
      expect(link).toHaveAttribute("href", BOOKING);
      expect(link).toHaveAttribute("target", "_blank");
      expect(link.getAttribute("rel")).toContain("noopener");
      // ⛔ And exactly one way in, in every state. Two was the bug before
      // today; zero was the bug this morning.
      expect(screen.getAllByRole("link", { name: /book|calendar/i })).toHaveLength(1);
    });
  }

  it("renders NOTHING when no booking URL is configured — never a dead link", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => preview({ partnerCallBookingUrl: null }),
    });
    render(<BoostCampaignPanel campaignId="c1" />);
    await screen.findByText("Fulfilment");
    expect(screen.queryByTestId("boost-booking-link")).toBeNull();
  });

  it("brings NO boosted sales material with it onto a normal deal", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => preview({ blockedReason: null, partnerCallBookingUrl: BOOKING }),
    });
    render(<BoostCampaignPanel campaignId="c1" />);
    await screen.findByTestId("boost-booking-link");

    // The exact things the owner objected to seeing on a normal deal.
    expect(screen.queryByTestId("boost-benefits")).toBeNull();
    expect(screen.queryByTestId("boost-quote")).toBeNull();
    expect(screen.queryByTestId("boost-partner-call")).toBeNull();
    expect(screen.getByRole("button", { name: /Boost this UGC Deal: included/i })).toBeEnabled();
    expect(screen.queryByText(/warm/i)).toBeNull();
  });
});

describe("⛔ the silences", () => {
  it("an INELIGIBLE plan is told why, not shown a dead button", async () => {
    await mountWith(preview({ eligible: false, blockedReason: "PLAN_NOT_ELIGIBLE" }));

    const copy = await screen.findByTestId("boost-ineligible");
    // ⬅️ 2026-08-31, twice. First "Max includes three" became "Max includes
    // unlimited"; then the owner separated the two numbers — *"3 boosted ugc
    // deals are included in the subscription … theres no cap of how many they
    // can pay for"* — so the copy names the INCLUSION and the absent CEILING.
    expect(copy.textContent).toMatch(/Pro\s+includes one boosted UGC Deal and allows up to three/i);
    expect(copy.textContent).toMatch(/Max includes three and has no limit on how many more/i);
    expect(screen.queryByRole("button", { name: /Boost this UGC Deal: included/i })).toBeNull();
  });

  it("renders NOTHING when the fulfilment migration is not deployed", async () => {
    const { container } = await mountWith(preview({ available: false }));
    await waitFor(() => expect(container.textContent).toBe(""));
  });

  // ⛳ RE-EXPRESSED 2026-08-26. This used to assert the panel rendered NOTHING
  // on a joined replica. Owner overruled it: *"im telling you this is wrong
  // you should be able to choose normal vs boosted how else would it become
  // boosted, you would have to upgrade it on the page"*. A joined UGC Deal now
  // gets the SAME opt-in button as any other, which is that "upgrade it on the
  // page" route.
  it("a joined UGC Deal gets the same boost offer as any other", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => preview({}) });
    render(<BoostCampaignPanel campaignId="c1" />);
    expect(await screen.findByTestId("boost-offer-open")).toBeTruthy();
  });

  it("⛔ AN EMPTY BALANCE NEVER BLOCKS AN INCLUDED BOOST (owner, 2026-08-31)", async () => {
    // ⬅️ INVERTED. This used to assert a short balance disabled the button and
    // named the missing credits. Boosting does not touch credits any more —
    // the included ones are free and the one past them is refused with an
    // upgrade, not a price — so a top-up prompt here would sell a creator
    // something that cannot unblock them.
    await mountWith(
      preview({ activeCount: 1, balanceCredits: 0, shortfallCredits: 0 }),
    );

    await screen.findByTestId("boost-quote");
    expect(screen.queryByTestId("boost-shortfall")).toBeNull();
    const button = screen.getByRole("button", { name: /Boost this UGC Deal: included/i });
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it("a NORMAL deal says nothing about boosting, even after the offer is opened", async () => {
    // ⛳ THE 2026-08-26 RULE, NOW ABSOLUTE (owner: "why is booking showing up
    // on normal campaigns, it should only be on boosted campaigns").
    //
    // ⚠️ HARDENED 2026-08-31. The old version allowed the booking block to
    // appear once the creator opened the offer, because back then the call was
    // a precondition of buying. It is not: the call is ACCOUNT SETUP on a deal
    // that is ALREADY boosted, so on a NORMAL deal it must never appear at
    // all. Every sentence asserted absent here is a claim about the PARTNER
    // rail, and every one of them is false of a deal posting through the API.
    fetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () => preview({
        partnerCallRequired: true,
        partnerCallBookingUrl: "https://calendly.com/swello-ai/onboarding",
      }),
    }));
    render(<BoostCampaignPanel campaignId="c1" />);

    // The card itself still renders, with its own truthful description.
    expect(await screen.findByText("Fulfilment")).toBeTruthy();
    expect(screen.getByText("Normal posting")).toBeTruthy();

    // …and nothing borrowed from the boosted product.
    expect(screen.queryByTestId("boost-partner-call")).toBeNull();
    expect(screen.queryByTestId("boost-partner-call-book")).toBeNull();

    // Opening the offer shows the BENEFITS and the price, and still no call.
    fireEvent.click(screen.getByTestId("boost-offer-open"));
    expect(await screen.findByTestId("boost-benefits")).toBeTruthy();
    expect(screen.queryByTestId("boost-partner-call")).toBeNull();
    // ⛳ AND THE BOOST IS AVAILABLE RIGHT THERE. Under the old gate this
    // button was replaced by the booking CTA.
    expect(screen.getByRole("button", { name: /Boost this UGC Deal: included/i })).toBeTruthy();
  });

  it("a BOOSTED deal shows the booking CTA and no second boost button", async () => {
    // ⛳⛳ THE INVERSION. This case asserted that PARTNER_CALL_REQUIRED hid the
    // charge button — the call standing in front of the purchase. Owner,
    // 2026-08-31: *"that shoudlnt be a thing"*. The booking CTA now belongs to
    // a deal that is already boosted and paid for, where the call is what gets
    // the creator's accounts connected.
    await mountWith(
      preview({
        boosted: true,
        partnerCallRequired: true,
        partnerCallBookingUrl: "https://calendly.com/swello-ai/onboarding",
      }),
    );

    expect(await screen.findByTestId("boost-partner-call")).toBeTruthy();
    expect(screen.getByTestId("boost-partner-call-book").getAttribute("href")).toBe(
      "https://calendly.com/swello-ai/onboarding",
    );
    // ⛔ No creator-side tick since 2026-08-26. The booking link stays; the
    // copy names the partner as the one who marks it.
    expect(screen.queryByTestId("boost-partner-call-attest")).toBeNull();
    expect(
      (await openTip("boost-partner-call-partner-marks")).textContent,
    ).toMatch(/marks the call as done/i);
    // ⛳ ONE BOOKING ACTION, NOT TWO (owner, 2026-08-31: *"this is too much
    // text"*). "Open the booking calendar" was printed TWICE on exactly this
    // state: the setup-step CTA and the always-on footnote below it. The
    // footnote stands down while the CTA is up, and its own case above still
    // proves it is present in every state where the CTA is not.
    expect(screen.queryByTestId("boost-booking-link")).toBeNull();
    // Already boosted, so nothing here offers to buy it again.
    expect(screen.queryByRole("button", { name: /Boost this UGC Deal: included/i })).toBeNull();
    expect(screen.queryByTestId("boost-offer-open")).toBeNull();
  });

  /**
   * ⛳⛳ THE REGRESSION OF 2026-09-01, PINNED. Owner, on a boosted UGC Deal
   * with all four platforms unconnected: *"wheres the book call button on
   * this, its cgone"*.
   *
   * WHY NOTHING CAUGHT IT. The deal page used to carry FIVE booking controls
   * — one on each platform card plus this one — so the four hid the fact that
   * this one was gated on `partnerCallRequired`. The moment the four were
   * removed (owner, same day: *"move book meeting button to only one place on
   * the card"*), every state where that flag is false became a deal that tells
   * the creator to book a call and offers nothing to press.
   *
   * The wire below is the OWNER'S ACTUAL DEAL, read off the live preview:
   * MAX (`entitledCount` 3, `ceilingCount` null = unlimited), one boost live,
   * and ZERO connected accounts — the state his screenshot showed, and the one
   * where the call is the only way forward.
   */
  describe("the ONE booking control, in the states that broke", () => {
    const BOOKING = "https://calendly.com/swello-ai/onboarding";
    const OWNER_DEAL = {
      boosted: true,
      eligible: true,
      activeCount: 1,
      entitledCount: 3,
      // ⛔ `null` is UNLIMITED on this wire, never zero. A MAX ceiling.
      ceilingCount: null,
      blockedReason: null,
      partnerCallBookingUrl: BOOKING,
    } as const;

    it("renders on a boosted deal with NOTHING connected and the call still owed", async () => {
      await mountWith(preview({ ...OWNER_DEAL, partnerCallRequired: true }));

      expect(
        (await screen.findByTestId("boost-partner-call-book")).getAttribute("href"),
      ).toBe(BOOKING);
      // The sentence belongs to the outstanding call, so it is here too.
      expect(screen.getByText(/Last step: connect your accounts/i)).toBeTruthy();
    });

    it("STILL renders once the partner has marked the call — the button is not gated on it", async () => {
      await mountWith(preview({ ...OWNER_DEAL, partnerCallRequired: false }));

      // ⛔ THIS IS THE BUG. `partnerCallRequired: false` used to delete the
      // only booking control on the card and leave a boosted deal with no way
      // to reach the calendar at all.
      expect(
        (await screen.findByTestId("boost-partner-call-book")).getAttribute("href"),
      ).toBe(BOOKING);
      // "Last step" is no longer true, so it does stand down.
      expect(screen.queryByText(/Last step: connect your accounts/i)).toBeNull();
    });

    it("is exactly ONE control, never two", async () => {
      await mountWith(preview({ ...OWNER_DEAL, partnerCallRequired: false }));

      await screen.findByTestId("boost-partner-call-book");
      // The quiet footnote is for a NORMAL deal, which has no button.
      expect(screen.queryByTestId("boost-booking-link")).toBeNull();
      expect(screen.getAllByRole("link", { name: /book|calendar/i })).toHaveLength(1);
    });

    it("a NORMAL deal keeps the quiet footnote and grows no button", async () => {
      await mountWith(
        preview({ boosted: false, blockedReason: null, partnerCallBookingUrl: BOOKING }),
      );

      expect(await screen.findByTestId("boost-booking-link")).toBeTruthy();
      expect(screen.queryByTestId("boost-partner-call-book")).toBeNull();
    });

    it("renders nothing to press when no booking URL is configured — never a dead link", async () => {
      await mountWith(
        preview({ ...OWNER_DEAL, partnerCallRequired: true, partnerCallBookingUrl: null }),
      );

      await screen.findByTestId("boost-included-used");
      expect(screen.queryByTestId("boost-partner-call-book")).toBeNull();
      expect(screen.queryByTestId("boost-booking-link")).toBeNull();
    });
  });

  // ⛔ RE-EXPRESSED 2026-08-26, and again 2026-08-31 for the boosted case.
  // It used to click the attest button and prove it POSTed the campaign id
  // without charging. There is no attest button, so the property that survives
  // (and matters more) is: from the booking state, this panel writes NOTHING.
  it("the booking state issues no writes from a creator surface", async () => {
    await mountWith(
      preview({
        boosted: true,
        partnerCallRequired: true,
        partnerCallBookingUrl: "https://calendly.com/swello-ai/onboarding",
      }),
    );
    await screen.findByTestId("boost-partner-call");
    for (const button of screen.queryAllByRole("button")) fireEvent.click(button);
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter((c) => c[1]?.method && c[1].method !== "GET"),
      ).toHaveLength(0),
    );
  });

  it("a server refusal is surfaced, not swallowed", async () => {
    // The refusal a creator can actually hit now is the plan cap, raced: the
    // preview said there was room and the server, re-reading live state,
    // disagreed. Its message is the server's own sentence, shown verbatim.
    fetchMock.mockImplementation(async (_url: string, init?: { method?: string }) => {
      if (!init?.method || init.method === "GET") {
        return { ok: true, json: async () => preview({ activeCount: 1 }) };
      }
      return {
        ok: false,
        json: async () => ({
          error:
            "Your plan includes 3 boosted UGC Deals and you are using all of them. Upgrade to Max for unlimited boosted UGC Deals.",
          reason: "PLAN_BOOST_CAP",
          upgradeRequired: true,
        }),
      };
    });
    render(<BoostCampaignPanel campaignId="c1" />);
    await openBoostOffer();

    fireEvent.click(await screen.findByRole("button", { name: /Boost this UGC Deal: included/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Boost this UGC Deal$/ }));

    const err = await screen.findByTestId("boost-error");
    expect(err.textContent).toMatch(/upgrade to max/i);
  });
});

describe("the FULFILMENT line reads `fulfilment` and nothing else", () => {
  it("a NORMAL deal says Normal posting even with a stale boostRequestedAt", async () => {
    // ⛳⛳ THE OWNER'S REPORT, 2026-08-31, and the reason this block is the
    // INVERSE of what it was: *"voice cursor is a boosted campaign what do you
    // mean pending"*, *"what is pending boost ... that shoudlnt be a thing"*.
    //
    // The 2026-08-27 version of this test asserted the OPPOSITE — that a
    // pending deal must say "Boosted". That was the defect: the panel said
    // Boosted, with a BOOSTED badge, for a deal the database recorded as
    // NORMAL. `boostPending` no longer exists on the wire, so a NORMAL deal
    // says Normal posting and offers the boost, full stop.
    fetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () => preview({ boosted: false }),
    }));
    render(<BoostCampaignPanel campaignId="c1" />);

    expect(await screen.findByText("Normal posting")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Boosted" })).toBeNull();
    // It IS boostable, and pressing the button is all it takes.
    expect(screen.getByTestId("boost-offer-open")).toBeTruthy();
  });

  it("a BOOSTED deal with NO booked call reads Boosted and shows the setup step", async () => {
    // ⛳ THE NEW, REACHABLE STATE (owner 2026-08-31: *"yeah require a booked
    // meeting to get social media accounts set up for boosted campaigns but
    // dont make it make the boosted account pending"*). It did not exist
    // before, because boosting implied the call.
    fetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () =>
        preview({
          boosted: true,
          partnerCallRequired: true,
          partnerCallBookingUrl: "https://calendar.example/book",
        }),
    }));
    render(<BoostCampaignPanel campaignId="c1" />);

    // Boosted, truthfully — the purchase is complete.
    expect(await screen.findByRole("heading", { name: "Boosted" })).toBeTruthy();
    expect(screen.queryByText("Normal posting")).toBeNull();
    // ⛔ AND THE COPY MUST READ AS A NEXT STEP, NOT AS A STUCK PURCHASE. This
    // is the difference the owner was pointing at; assert it on the words.
    const call = screen.getByTestId("boost-partner-call");
    // ⛳⛳ FOUR SENTENCES BECAME FIVE WORDS AND A BUTTON (owner, 2026-08-31:
    // *"this is too much text, redesign this to express it in i icons or ui
    // somewhere or simplify it into a few words"*). Three paragraphs used to
    // explain one call. What is PRINTED is now the action and a five-word
    // next step; the "why" is one click away and asserted below, unchanged.
    expect(call.textContent).toMatch(/Last step: connect your accounts\./);
    expect(screen.getByTestId("boost-partner-call-book")).toBeTruthy();

    // ⛔ AND IT STILL MUST NOT READ AS A STUCK PURCHASE — visibly OR in the
    // tip. This is the difference the owner was pointing at, so the ban holds
    // over both, not only over what shrank.
    const why = await openTip("boost-partner-call-partner-marks");
    expect(why.textContent).toMatch(/boosted and live/i);
    expect(why.textContent).toMatch(/connects them on that call/i);
    expect(call.textContent).not.toMatch(/pending|before boosting|waiting/i);
    expect(why.textContent).not.toMatch(/pending|before boosting|waiting/i);
  });

  it("a BOOSTED deal with its call already booked shows no setup prompt", async () => {
    fetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () => preview({ boosted: true, partnerCallRequired: false }),
    }));
    render(<BoostCampaignPanel campaignId="c1" />);

    expect(
      await screen.findByRole("heading", { name: "Boosted" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("boost-offer-open")).toBeNull();
    expect(screen.queryByTestId("boost-partner-call")).toBeNull();
  });
});


// ⛳ OWNER, 2026-10-19: "naw it'll just be there but u cant post more vids
// unless u switch it back to normal campaign". A boosted deal the plan no
// longer covers says so, offers BOTH ways out, and its switch is two-step.
describe("an UNCOVERED boosted deal (the plan no longer covers Boosted posting)", () => {
  const uncovered = () =>
    preview({ eligible: false, boosted: true, boostedAt: "2026-06-01T00:00:00.000Z", blockedReason: "PLAN_NOT_ELIGIBLE", boostedPostingCovered: false });

  it("says why, with a switch to normal posting and an upgrade, and still shows it as boosted", async () => {
    await mountWith(uncovered());
    const block = await screen.findByTestId("boost-uncovered");
    expect(block.textContent).toContain("Your plan no longer includes Boosted posting for this UGC deal.");
    expect(screen.getByTestId("boost-switch-to-normal")).toBeTruthy();
    expect(screen.getByTestId("boost-uncovered-upgrade")).toBeTruthy();
    // Never "Normal posting" for a deal the database records BOOSTED.
    expect(screen.queryByText("Normal posting")).toBeNull();
    expect(screen.queryByTestId("boost-ineligible")).toBeNull();
  });

  it("the switch is two-step: the first press only asks, the confirm sends DELETE", async () => {
    await mountWith(uncovered());
    fireEvent.click(await screen.findByTestId("boost-switch-to-normal"));
    expect(fetchMock.mock.calls.some(([, init]) => (init as { method?: string } | undefined)?.method === "DELETE")).toBe(false);
    const confirmCopy = screen.getByTestId("boost-switch-confirm-copy").textContent ?? "";
    expect(confirmCopy).toMatch(/already holds still go out, including held ones once you\s+approve them/);
    expect(confirmCopy).toMatch(/accounts the posting partner runs/);
    expect(confirmCopy).not.toMatch(/Ripple team/);
    fireEvent.click(screen.getByTestId("boost-switch-confirm"));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url, init]) => url === "/api/campaigns/c1/boost" && (init as { method?: string } | undefined)?.method === "DELETE")).toBe(true),
    );
  });

  it("an UNPAID monthly charge on a plan that includes the deal: its own sentence and a top-up, not the upgrade", async () => {
    await mountWith(
      preview({ eligible: true, boosted: true, boostedAt: "2026-06-01T00:00:00.000Z", boostedPostingCovered: false, boostedPostingUncoveredReason: "UNPAID" }),
    );
    const block = await screen.findByTestId("boost-uncovered");
    expect(block.textContent).toContain("paused until its monthly charge of 30 credits goes through");
    expect(block.textContent).not.toMatch(/upgrade/i);
    const action = screen.getByTestId("boost-uncovered-upgrade");
    expect(action.getAttribute("href")).toBe("/credits");
    expect(action.textContent).toBe("Top up credits");
  });

  it("a COVERED boosted deal shows no switch at all (it stays one-way)", async () => {
    await mountWith(preview({ boosted: true, boostedAt: "2026-06-01T00:00:00.000Z", activeCount: 1, boostedPostingCovered: true }));
    await screen.findByText("Fulfilment");
    expect(screen.queryByTestId("boost-uncovered")).toBeNull();
    expect(screen.queryByTestId("boost-switch-to-normal")).toBeNull();
  });
});
