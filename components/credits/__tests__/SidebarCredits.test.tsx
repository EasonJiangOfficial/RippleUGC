// @vitest-environment jsdom
/**
 * SidebarCredits — the credit readout pinned in the creator nav.
 *
 * It is chrome on EVERY page, which raises the stakes on the two states that
 * must show no figure: a LITE/FREE creator (owner spec Q8 — outside the credit
 * system entirely) and an ADMIN (never charged; the API deliberately sends no
 * numeric field). A wrong number here follows the creator around the whole app.
 *
 * The Q8 assertions query the RENDERED TEXT rather than the branch, for the
 * same reason CreditBalanceCard's do: "the component returned null" and "no
 * credit figure is on screen" are different claims, and only the second is the
 * requirement.
 */
import { credits } from "@/components/credits/use-credit-balance";
import { notifyCreditsChanged } from "@/components/credits/credits-changed";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent } from "@testing-library/react";
import { SidebarCredits } from "@/components/credits/SidebarCredits";
import type { CreditBalanceView } from "@/components/credits/use-credit-balance";

const METERED: CreditBalanceView = {
  metered: true,
  plan: "PRO",
  balanceCredits: 142,
  monthlyAllotmentCredits: 500,
  postCostCredits: 1,
  editCostCredits: 4,
  accountStatus: "ACTIVE",
  currentCycleKey: "2026-08",
  lowBalance: false,
};

const originalLocation = window.location;

beforeEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: { href: "https://app.test/dashboard" },
  });
});

afterEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: originalLocation,
  });
  cleanup();
  vi.unstubAllGlobals();
});

describe("metered (PRO/MAX)", () => {
  it("shows the balance and the top-up action", () => {
    render(<SidebarCredits balance={METERED} />);
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("142 credits");
    // The chip is "Credits {n}" plus "Get more".
    expect(screen.getByTestId("sidebar-credits-topup").textContent).toBe("Get more");
  });

  /**
   * ⬅️ REWRITTEN 2026-08-31, OWNER RULING. Two cases used to live here: one
   * pinned the `/ 500` denominator and the meter's `aria-valuemax`, the other
   * pinned that the bar CLAMPED when the balance ran past the allotment. The
   * owner screenshotted the rail reading `500 credits / 190`, bar full, and
   * said: *"im not really sure why it's out of 190, there should be no ceiling
   * cap"*.
   *
   * They are right and it is arithmetic, not taste: the monthly allotment is
   * ADDED to whatever is left (spec Q2, reversed 2026-07-31) and purchased
   * credits stack on top, so the balance was never bounded by the allotment. A
   * fraction whose numerator may exceed its denominator measures nothing, and
   * the clamp the old case asserted was the defect wearing a guard.
   *
   * Nothing was weakened: the same two fixtures are still rendered, and the
   * assertion is now that NO fraction and NO meter appear for either — which
   * the old component would have failed.
   */
  it.each([142, 900])(
    "shows a balance of %i with NO denominator and NO meter",
    (balanceCredits) => {
      const { container } = render(
        <SidebarCredits balance={{ ...METERED, balanceCredits }} />,
      );
      expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe(
        credits(balanceCredits),
      );
      expect(screen.queryByTestId("sidebar-credits-meter")).toBeNull();
      // The allotment must not appear as a denominator anywhere in the block.
      expect(container.textContent ?? "").not.toContain(
        `/ ${METERED.monthlyAllotmentCredits}`,
      );
      expect(container.textContent ?? "").not.toContain(
        `of ${METERED.monthlyAllotmentCredits}`,
      );
    },
  );

  // ui-F1: a Pro / Max month with included edits left and nothing bought is
  // not a credit wall: no "0 credits", no Low, no Get more.
  it("renders nothing at a 0 balance while the plan covers the next edit", () => {
    const { container } = render(
      <SidebarCredits balance={{ ...METERED, balanceCredits: 0, nextEditNeedsCredits: false }} />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("still shows a 0 balance once the month's included edits are used", () => {
    render(
      <SidebarCredits balance={{ ...METERED, balanceCredits: 0, nextEditNeedsCredits: true, lowBalance: true }} />,
    );
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("0 credits");
    expect(screen.getByTestId("sidebar-credits-status").textContent).toBe("Low");
  });

  it("uses the singular for exactly one credit", () => {
    render(<SidebarCredits balance={{ ...METERED, balanceCredits: 1, lowBalance: true }} />);
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("1 credit");
  });

  it("marks a low balance without hiding the top-up", () => {
    render(<SidebarCredits balance={{ ...METERED, balanceCredits: 3, lowBalance: true }} />);
    expect(screen.getByTestId("sidebar-credits-status").textContent).toBe("Low");
    expect(screen.getByTestId("sidebar-credits-topup")).toBeTruthy();
  });

  it("a FROZEN account is told the truth and is NOT sold credits", () => {
    // An operator freeze is not a shortfall: a top-up here would take money for
    // work that still could not be scheduled. Same rule as CreditBalanceCard.
    render(<SidebarCredits balance={{ ...METERED, accountStatus: "FROZEN" }} />);
    expect(screen.getByTestId("sidebar-credits-status").textContent).toBe("On hold");
    expect(screen.queryByTestId("sidebar-credits-topup")).toBeNull();
  });

  it("a paused plan keeps its balance but is NOT offered more credits", () => {
    render(<SidebarCredits balance={{ ...METERED, editingPaused: true }} />);
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("142 credits");
    expect(screen.queryByTestId("sidebar-credits-topup")).toBeNull();
  });

  /**
   * This used to assert the button POSTed straight to /api/credits/topup and
   * surfaced the server's refusal. It now NAVIGATES to /credits instead, where
   * the packs and the sizing slider live.
   *
   * The intent behind the old test — "this button is not a dead end" — is what
   * still matters, and it is now stronger: the direct-to-Stripe version WAS a
   * dead end for any non-metered plan, which 403s with "Your plan doesn't use
   * credits". A link cannot 403.
   */
  it("links to the credits page rather than firing a checkout from the sidebar", () => {
    render(<SidebarCredits balance={METERED} />);
    const link = screen.getByTestId("sidebar-credits-topup");
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/credits");
  });

  /**
   * ⬅️ ADDED 2026-08-08. A balance is only actionable NEXT TO A PRICE: "142
   * credits" answers nothing on its own, and the two figures that turn it into
   * an answer were already on the wire and being dropped on the floor here.
   *
   * The expected strings are DERIVED FROM THE FIXTURE, never typed as 1 and 4.
   * The rate table is versioned (`CREDIT_RATE_VERSION`); a literal would keep
   * passing after a rate change while the component rendered the new number,
   * which is the exact failure this guard exists to catch.
   */
  it("says what the next actions cost, read from the wire and not restated", () => {
    render(<SidebarCredits balance={METERED} />);
    const costs = screen.getByTestId("sidebar-credits-costs");
    // The UNIT is part of the price — bare numbers name nothing. Pinned as
    // "credit(s)" via the same helper the component uses, so a rate table that
    // prices an action at exactly 1 cannot produce "1 credits".
    // ⬅️ UPDATED 2026-08-28: "per platform" is now part of the price, because
    // it is part of the CHARGE. `postCostCredits` is the per-platform unit
    // (rate table v3), so the old bare "Post 0.5 credits" quoted a
    // four-platform creator a quarter of what they are billed. This rail
    // cannot know a fan-out, so it states the RATE — true at every fan-out —
    // the same way `PremiumPostCostNote` does for a null platform count.
    // ⬅️ UPDATED 2026-08-31. The two prices used to be one run joined by a
    // middot, which wrapped mid-phrase in a 240px rail. Owner: *"this is
    // formatted weirdly have a costs: then under that each of the costs on
    // separate lines"*. Each cost is its own element now, so the assertion is
    // per LINE rather than on one concatenated string — which is also what
    // proves they are separate lines and not one wrapped run.
    const lines = Array.from(costs.querySelectorAll("p")).map((n) => n.textContent);
    // ⬅️ MOVED TO THE NEW RULING 2026-09-05, NOT WEAKENED (journey stream).
    // The old two lines said "Post <n> per platform", which priced ORDINARY
    // posting at the boosted rate. Ordinary posting costs nothing; only boosted
    // posting is metered. Owner's vocabulary ruling, 2026-09-05: the two terms
    // are "boosted UGC deal" and "boosted posting" — never "premium" anything.
    // So the rail now names WHICH post costs, and says the free rail is free.
    // The per-LINE shape is still the assertion, because that is what proves
    // they are separate elements and not one wrapped run.
    // ⬅️ MOVED 2026-10-21 (owner: "disable the credits system except for
    // editing"). The boosted-post line is gone: credits pay for edits only, and
    // posting is free on every rail.
    expect(lines).toEqual([
      "Costs:",
      `Edit ${credits(METERED.editCostCredits)}`,
      "Posting free",
    ]);
    expect(costs.textContent).not.toMatch(/boost|premium|per platform/i);
    expect(costs.textContent).toMatch(/credits?/);
    // ⛳ IT HAS TO SAY IT IS A COST. Owner, 2026-08-26: "mention cost". Two
    // numbers beside a BALANCE readout are ambiguous — they read as another
    // amount the creator has, not as what an action takes off them.
    expect(costs.textContent).toMatch(/^Costs:/);
  });

  it("moves with the rate table instead of pinning today's prices", () => {
    // Not vacuous: the SAME query above found 1/4, so this proves the numbers
    // are rendered from props rather than hard-coded anywhere.
    render(
      <SidebarCredits balance={{ ...METERED, postCostCredits: 7, editCostCredits: 9 }} />,
    );
    const lines = Array.from(
      screen.getByTestId("sidebar-credits-costs").querySelectorAll("p"),
    ).map((n) => n.textContent);
    expect(lines).toEqual([
      "Costs:",
      "Edit 9 credits",
      "Posting free",
    ]);
  });

  it("a FROZEN account still sees the prices — it is a price list, not an offer", () => {
    render(<SidebarCredits balance={{ ...METERED, accountStatus: "FROZEN" }} />);
    expect(screen.getByTestId("sidebar-credits-costs")).toBeTruthy();
    // …and still no way to buy. The two are independent.
    expect(screen.queryByTestId("sidebar-credits-topup")).toBeNull();
  });
});

describe("unlimited (ADMIN)", () => {
  const UNLIMITED: CreditBalanceView = { metered: false, unlimited: true, plan: "ADMIN" };

  // ⬅️ REVERSED 2026-10-23 (owner: "Just offer editing services for Pro and
  // Max. Don't offer any credits."). The admin readout used to say
  // "Unlimited. Included for admins." with a "Get more credits" link. The
  // credit chip is for creators who can buy packs, so an admin sees nothing.
  it("renders nothing: no Unlimited word, no number, no top-up", () => {
    const { container } = render(<SidebarCredits balance={UNLIMITED} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId("sidebar-credits-topup")).toBeNull();
    expect(container.textContent ?? "").not.toMatch(/unlimited|included for admins/i);
  });

  it("renders nothing collapsed either", () => {
    const { container } = render(<SidebarCredits balance={UNLIMITED} collapsed />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("OWNER SPEC Q8 — a non-metered creator sees NOTHING", () => {
  const LITE: CreditBalanceView = { metered: false, plan: "LITE" };

  it("renders no DOM at all", () => {
    const { container } = render(<SidebarCredits balance={LITE} />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each([/credit/i, /top.?up/i, /unlimited/i])("never renders %s", (pattern) => {
    render(<SidebarCredits balance={LITE} />);
    expect(screen.queryByText(pattern)).toBeNull();
  });

  it("renders NO NUMBER of any kind — not even a zero", () => {
    const { container } = render(<SidebarCredits balance={LITE} />);
    expect(container.textContent ?? "").not.toMatch(/\d/);
  });

  it("stays silent in the collapsed rail too", () => {
    const { container } = render(<SidebarCredits balance={LITE} collapsed />);
    expect(container).toBeEmptyDOMElement();
  });

  it("PROVES THE ASSERTIONS ARE NOT VACUOUS: the same queries find a metered creator", () => {
    // Without this, every assertion above would still pass if the component
    // were deleted outright.
    render(<SidebarCredits balance={METERED} />);
    expect(screen.getByTestId("sidebar-credits")).toBeTruthy();
    expect(screen.queryAllByText(/credit/i).length).toBeGreaterThan(0);
  });
});

describe("the collapsed icon rail", () => {
  it("keeps the figure and drops the meter and the button — not a clipped bar", () => {
    render(<SidebarCredits balance={METERED} collapsed />);
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("142");
    expect(screen.queryByTestId("sidebar-credits-meter")).toBeNull();
    expect(screen.queryByTestId("sidebar-credits-topup")).toBeNull();
    // The full readout survives for screen readers and the hover title. ⬅️
    // LOOSENED from an exact string to a substring on 2026-08-08, when the
    // prices joined the readout — the assertion is "the balance sentence is
    // still spoken", and pinning the WHOLE node made it fail on an addition it
    // was never about.
    // ⬅️ 2026-08-31: "of 500 this month" went with the denominator. The
    // balance sentence is still spoken; it is just no longer a fraction.
    expect(screen.getByText(/142 credits/)).toBeTruthy();
  });

  it("speaks the prices too — a bare figure is not actionable without them", () => {
    render(<SidebarCredits balance={METERED} collapsed />);
    // Derived from the fixture, never literals: the rate table is versioned and
    // a hard-coded 4 would keep passing after a rate change while the component
    // rendered the new number.
    //
    // ⬅️ MOVED TO THE NEW RULING 2026-09-05, NOT WEAKENED. This used to read
    // "premium post costs N credit…", which is the exact word the owner struck:
    // *"There's no premium posting, premium whatever"* — the two terms are
    // "boosted UGC deal" and "boosted posting". It also priced the FREE rail as
    // if it were metered, so the sentence now ends by saying so.
    //
    // ⚠️ This matches the SPOKEN sentence (`costsSpoken`, the `sr-only` span at
    // SidebarCredits.tsx:273), NOT the visual cost lines — the two are worded
    // differently on purpose and only the spoken one is a sentence. That is
    // what the original assertion targeted too, and it is the string a screen
    // reader actually reads out.
    expect(
      screen.getByText(
        new RegExp(
          `An edit costs ${METERED.editCostCredits} credits.*` +
            `posting is free`,
          "s",
        ),
      ),
    ).toBeTruthy();
  });
});

describe("the fetch path", () => {
  it("loads the balance from /api/credits/balance", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(METERED), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    render(<SidebarCredits />);
    await waitFor(() => expect(screen.getByTestId("sidebar-credits-amount")).toBeTruthy());
    // ⛔ NEVER CACHED — the money readout, and the top-up return polls it.
    expect(fetchMock).toHaveBeenCalledWith("/api/credits/balance", {
      cache: "no-store",
    });
  });

  it("FAILS QUIET, NOT FAILS ZERO — a failed fetch shows nothing, never a zero", async () => {
    // Persistent chrome: a permanent "your balance didn't load" strip above the
    // profile row would follow the creator around the app for one flaky
    // request. Rendering "0 credits" would be worse still — it would tell a
    // creator with a full balance that they cannot post.
    // (Not vacuous: the test above proves the SAME render path DOES paint a
    // figure when the fetch succeeds.)
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<SidebarCredits />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(container.textContent ?? "").not.toMatch(/\d/);
  });

  it("does not fetch at all when a balance was supplied", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<SidebarCredits balance={METERED} />);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/**
 * ⬅️ ADDED 2026-09-06 — THE STALE READOUT, AND THE ANIMATION THE OWNER ASKED
 * FOR IN THE SAME SENTENCE.
 *
 * Owner: *"when I scheduled a boosted post why didnt it charge me the credits,
 * it didnt take it away, also there should be an animation of the number of
 * credits going down"*. It HAD charged them — `CreditLedgerEntry` DEBIT
 * `PREMIUM_POST` −2.00, `balanceAfter` 498.00 — and this rail still read 500.
 * The money was right and the DISPLAY was stale, because
 * `CREDITS_CHANGED_EVENT` was fired from exactly one place: the return leg of
 * BUYING credits. Nothing fired it when a post SPENT them.
 *
 * These pin the two halves of the fix from the READER's side. The WRITER's side
 * — that a real spend actually fires the event — is pinned where the spend
 * happens: `lib/planner/__tests__/batch-post-run-credits.test.ts`.
 */
describe("a spend reaches the rail", () => {
  const balanceResponse = (balanceCredits: number) =>
    new Response(JSON.stringify({ ...METERED, balanceCredits }), { status: 200 });

  /** jsdom's `matchMedia` stub (vitest.setup.ts) always answers `matches: false`. */
  function stubReducedMotion(reduce: boolean) {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: reduce && query.includes("prefers-reduced-motion"),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
  }

  it("re-reads the balance when a spend announces a change", async () => {
    // The regression, from the reader's end: the rail must not sit on its first
    // render after the number underneath it has moved.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(balanceResponse(500))
      .mockResolvedValue(balanceResponse(498));
    vi.stubGlobal("fetch", fetchMock);

    render(<SidebarCredits />);
    await waitFor(() =>
      expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("500 credits"),
    );

    // Exactly what a successful `POST /api/posts` on a boosted deal now does.
    notifyCreditsChanged();

    await waitFor(() =>
      // LANDS EXACTLY on the server's figure — not near it, not rounded to it.
      expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("498 credits"),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("prefers-reduced-motion SNAPS — no tween, no intermediate figure", async () => {
    stubReducedMotion(true);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(balanceResponse(500))
      .mockResolvedValue(balanceResponse(498));
    vi.stubGlobal("fetch", fetchMock);

    const seen: string[] = [];
    const { container } = render(<SidebarCredits />);
    const record = () => {
      const node = container.querySelector('[data-testid="sidebar-credits-amount"]');
      const text = node?.textContent ?? "";
      if (text && seen[seen.length - 1] !== text) seen.push(text);
    };
    await waitFor(() => {
      record();
      expect(seen).toContain("500 credits");
    });

    notifyCreditsChanged();
    await waitFor(() => {
      record();
      expect(seen).toContain("498 credits");
    });

    // The whole assertion: TWO figures were ever rendered, the two the server
    // sent. A tween would have painted 499.5 between them.
    expect(seen).toEqual(["500 credits", "498 credits"]);
  });

  it("does NOT animate the first paint — 0 → 500 on every page load is noise", async () => {
    // A count-up from nothing is the single most obvious way to get this wrong,
    // and it would put a "0 credits" frame on a rail whose whole fail-quiet
    // rule exists to forbid one.
    const fetchMock = vi.fn().mockResolvedValue(balanceResponse(500));
    vi.stubGlobal("fetch", fetchMock);

    const seen: string[] = [];
    const { container } = render(<SidebarCredits />);
    const record = () => {
      const text =
        container.querySelector('[data-testid="sidebar-credits-amount"]')?.textContent ?? "";
      if (text && seen[seen.length - 1] !== text) seen.push(text);
    };
    await waitFor(() => {
      record();
      expect(seen.length).toBeGreaterThan(0);
    });
    record();
    expect(seen).toEqual(["500 credits"]);
  });

  it("the collapsed icon rail animates too, and speaks the REAL figure throughout", async () => {
    // Two rails showing the same number must not disagree, and the `sr-only`
    // sentence must never carry a mid-animation frame: an assistive reading of
    // "499.5 credits" that was true for 16ms is worse than no animation at all.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(balanceResponse(500))
      .mockResolvedValue(balanceResponse(498));
    vi.stubGlobal("fetch", fetchMock);

    render(<SidebarCredits collapsed />);
    await waitFor(() =>
      expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("500"),
    );
    notifyCreditsChanged();
    await waitFor(() =>
      expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("498"),
    );
    expect(screen.getByText(/498 credits/)).toBeTruthy();
  });

  it("a FAILED re-read keeps the LAST REAL figure — it never invents one", async () => {
    // The fail-quiet contract, carried through the animation layer. The three
    // states stay distinct and none of them is 0.
    //
    // ⚠️ NOT the same ruling as a failed FIRST fetch (which renders nothing —
    // see "FAILS QUIET, NOT FAILS ZERO" above). There `balance` is null and
    // there is no figure to keep. Here the server has already vouched for 500,
    // so the honest render is the last number it sent: blanking the rail or
    // tweening toward a 0 nobody sent would both be louder AND less true.
    // `useCreditBalance` deliberately leaves `balance` alone on a failed
    // reload; this pins that the display layer does not undo it.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(balanceResponse(500))
      .mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<SidebarCredits />);
    await waitFor(() =>
      expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("500 credits"),
    );
    notifyCreditsChanged();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("sidebar-credits-amount").textContent).toBe("500 credits");
    expect(container.textContent ?? "").not.toMatch(/\b0 credits\b/);
  });
});
