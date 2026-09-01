// @vitest-environment jsdom
/**
 * ⛳ THE PER-POST RAIL TOGGLE, AND THE ONE LINE OF WARM-UP GUIDANCE BESIDE IT.
 *
 * Owner, 2026-08-29, verbatim:
 *   *"have the boosted and normal toggle on the posting and planning flow
 *     aswell as the post planner slideout"*
 *   *"for boosted camapigns they should be able to post normally with api or
 *     boosted, with boosted posting being defualt on toggle, nomral campagins
 *     can only post normally"*
 *   *"create a new ui element for all those surfaces that auto warmup is not
 *     included for normal posting"*
 *
 * The table, which is the whole feature:
 *   BOOSTED deal   toggle, defaulting to BOOSTED (the option that spends).
 *   NORMAL deal    NO toggle at all — not a disabled one. The boosted rail is
 *                  unreachable there (`PREMIUM_REQUIRES_BOOSTED_CAMPAIGN`).
 *
 * ⚠️ THE PRICE MUST FOLLOW THE TOGGLE, NOT THE CAMPAIGN. That is the failure
 * this file is really guarding: a switch that flips the rail while the button
 * keeps quoting the boosted figure would promise a charge the server does not
 * take (and vice versa). Every figure below is read from
 * `postRailCost`/`priceCredits`, never typed as a literal.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { postRailCost } from "@/lib/credits/premium-post-cost";
import { priceCredits } from "@/lib/credits/rates";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "user-1", email: "u@example.com" } },
    status: "authenticated",
  }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

const TOGGLE = "post-rail-toggle";
/**
 * ⛳ THE RAIL IS A SEGMENTED RADIO GROUP SINCE 2026-08-31. Owner, verbatim:
 * *"This is not the type of toggle I want. I want a toggle between boosted and
 * normal posting. It should not be like a switch toggle. It should just be like
 * both of them are there and then you switch between them"*.
 *
 * So a flip is "click the OTHER segment", never "click the switch", and the
 * armed rail is read from the native `checked` of that segment's radio instead
 * of from `aria-checked` on a `role="switch"`. The assertions in this file are
 * the SAME assertions; only the shape of the control they read has changed.
 */
type Rail = "BOOSTED" | "NORMAL";
const railRadio = (rail: Rail, prefix = TOGGLE) =>
  screen.getByTestId(`${prefix}-${rail}`) as HTMLInputElement;
const chooseRail = (rail: Rail, prefix = TOGGLE) =>
  fireEvent.click(railRadio(rail, prefix));

const GUIDANCE = "normal-rail-warmup-note";
const COST_LABEL = "schedule-post-cost-label";

/** The PER-PLATFORM unit price, from the rate table. Never a literal. */
const UNIT = priceCredits("PREMIUM_POST", 1);

const IG_ACCOUNT = {
  id: "acc-ig-1",
  platform: "INSTAGRAM",
  username: "iggy",
  tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};

/**
 * ⛳ THE BOOSTED RAIL'S ACCOUNT. Added 2026-08-31, when the account list
 * started following the toggle: a boosted deal now holds TWO sets of accounts
 * and each rail lists only its own (`accountMatchesRail`). A fixture with only
 * an API account describes a boosted deal whose boosted rail is EMPTY — a real
 * and separately handled screen, but not the one these tests are about. The
 * partner handle is what makes this a boosted deal that can actually
 * boost-post, which is the premise every assertion here rests on.
 */
const PARTNER_ACCOUNT = {
  id: "acc-partner-1",
  platform: "INSTAGRAM",
  username: "iggy.partner",
  tokenExpiresAt: null,
  provider: "PARTNER",
};

/**
 * ⛳ ONLY A BOOSTED DEAL HOLDS PARTNER HANDLES. `upsertPartnerHandleAccount` is
 * the only writer of a token-less `provider: "PARTNER"` row and it mints them
 * against boosted campaigns, so a NORMAL deal carrying one would be a fixture
 * describing a state the product cannot reach. Each deal therefore gets exactly
 * the accounts it could really have — which is also what keeps the platform
 * count an honest 1 on both sides of the toggle.
 */
function accountsFor(fulfilment: "BOOSTED" | "NORMAL") {
  return fulfilment === "BOOSTED" ? [IG_ACCOUNT, PARTNER_ACCOUNT] : [IG_ACCOUNT];
}

function campaign(fulfilment: "BOOSTED" | "NORMAL") {
  return {
    id: "camp-1",
    name: "Personal Brand",
    color: "#3b82f6",
    connectedAccounts: accountsFor(fulfilment),
    brandId: null,
    requiredPlatforms: [],
    fulfilment,
  };
}

function slideoutProps(fulfilment: "BOOSTED" | "NORMAL") {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Personal Brand",
    campaignColor: "#3b82f6",
    campaignAccounts: accountsFor(fulfilment),
    campaigns: [campaign(fulfilment)],
    prefillDate: "2030-06-09",
    onPostCreated: vi.fn(),
  } as unknown as React.ComponentProps<typeof PlannerSlideout>;
}

/** A metered PRO balance, so the cost figures render at all. */
const BALANCE = {
  metered: true,
  plan: "PRO",
  balanceCredits: 50,
  monthlyAllotmentCredits: 100,
  postCostCredits: UNIT,
  editCostCredits: 4,
  accountStatus: "ACTIVE",
  currentCycleKey: "2026-08",
  lowBalance: false,
};

function stubServer() {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.includes("/api/credits/balance")) {
        return { ok: true, json: async () => BALANCE } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  stubServer();
});

async function openCompose(fulfilment: "BOOSTED" | "NORMAL") {
  render(<PlannerSlideout {...slideoutProps(fulfilment)} />);
  await screen.findByRole("button", { name: /schedule post/i });
}

/**
 * Select the one connected account, so the platform count is a real 1.
 *
 * ⛳ NOT BY ID SINCE 2026-08-31. The account list now follows the toggle
 * (`accountMatchesRail`), and this deal holds exactly one account per rail, so
 * "the one connected account" is still exactly right — it is just a different
 * row on each side of the switch and cannot be named by a fixed id. Asserts the
 * count, so a fixture that grew a second account on one rail fails here rather
 * than quietly making `platformCount: 1` a lie.
 */
async function selectAccount() {
  const rows = await screen.findAllByTestId(/^account-checkbox-/);
  expect(rows).toHaveLength(1);
  const input = rows[0].querySelector("input") as HTMLInputElement;
  if (!input.checked) fireEvent.click(input);
}

describe("the rail toggle on a BOOSTED deal", () => {
  it("renders, and starts on boosted — the option that spends", async () => {
    await openCompose("BOOSTED");
    await screen.findByTestId(TOGGLE);
    // Both rails are on screen and BOOSTED is the checked one — a real radio
    // group, so a screen reader hears "Boosted, selected, 1 of 2" rather than
    // "Boosted posting, on".
    expect(railRadio("BOOSTED").checked).toBe(true);
    expect(railRadio("NORMAL").checked).toBe(false);
    // Boosted is the selected rail, so the guidance about the OTHER one is
    // not on screen yet.
    expect(screen.queryByTestId(GUIDANCE)).toBeNull();
  });

  /**
   * ⛳ A RADIO GROUP, NOT TWO BUTTONS. A segmented control that picks one of N
   * mutually exclusive things has to ANNOUNCE that: "Boosted, selected, 1 of
   * 2", and arrow keys have to move between the cells. The deal page's own
   * strip (app/campaigns/[id]) is a `role="group"` of `aria-pressed` buttons
   * with no arrow-key handling, which is a filter's shape — so this one opts
   * into `SegmentedTabs`' `radio` mode instead of copying that.
   *
   * ⚠️ WHAT IS PINNED HERE IS THE SHAPE, because the BEHAVIOUR is the
   * browser's. Each cell is a native `<input type="radio">` sharing one name,
   * so roving tab order, ArrowLeft/ArrowRight/Home/End and the selected-state
   * announcement come from the platform and cannot rot in our code. jsdom does
   * not implement radio arrow navigation, so asserting it here would test
   * nothing; it was verified in a real browser instead (Chromium: ArrowRight
   * moves BOOSTED → NORMAL, ArrowLeft back, and one Tab leaves the group).
   * What CAN rot is this markup — a hand-rolled pair of buttons would pass
   * every other test in this file — so that is what this guards.
   */
  it("is a radio group with a name, one radio per rail, and the armed one checked", async () => {
    await openCompose("BOOSTED");
    const group = await screen.findByRole("radiogroup", { name: "Posting rail" });
    expect(group).toBeTruthy();
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(2);
    // One shared `name` is what makes the browser treat them as ONE group.
    const names = new Set(radios.map((r) => r.getAttribute("name")));
    expect(names.size).toBe(1);
    expect([...names][0]).toBeTruthy();
    expect(railRadio("BOOSTED").checked).toBe(true);
    expect(railRadio("NORMAL").checked).toBe(false);
  });

  it("switching to normal drops the credit figure to nothing, and back restores it", async () => {
    await openCompose("BOOSTED");
    await selectAccount();
    await screen.findByTestId(TOGGLE);

    // ON the boosted rail: the button carries the real per-platform figure.
    const boosted = await screen.findByTestId(COST_LABEL);
    const expected = postRailCost({
      rail: "BOOSTED",
      unitCredits: UNIT,
      platformCount: 1,
    }).credits;
    expect(expected).toBe(UNIT);
    expect(boosted.textContent).toContain(String(expected));

    // OFF: normal API posting is free, so there is NO figure on the button —
    // `postRailCost` says zero, and zero credits is rendered as no charge.
    chooseRail("NORMAL");
    await waitFor(() => expect(screen.queryByTestId(COST_LABEL)).toBeNull());
    expect(
      postRailCost({ rail: "NORMAL", unitCredits: UNIT, platformCount: 1 })
        .credits,
    ).toBe(0);

    // …and back, so the control is genuinely two-way.
    chooseRail("BOOSTED");
    await waitFor(() =>
      expect(screen.getByTestId(COST_LABEL).textContent).toContain(
        String(expected),
      ),
    );
  });

  it("says warm-up is not included once the normal rail is chosen", async () => {
    await openCompose("BOOSTED");
    await screen.findByTestId(TOGGLE);
    chooseRail("NORMAL");
    const note = await screen.findByTestId(GUIDANCE);
    expect(note.textContent).toMatch(/auto-warm-up is\s+not included/i);
    // The way OUT is named on the surface that has one.
    expect(note.textContent).toMatch(/pick Boosted/i);
  });
});

describe("a NORMAL deal", () => {
  it("renders no toggle at all — not a disabled one", async () => {
    await openCompose("NORMAL");
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
    // …and neither segment is on screen on its own, so there is nothing to
    // pick and nothing wearing a dead control's shape.
    expect(screen.queryByTestId(`${TOGGLE}-BOOSTED`)).toBeNull();
    expect(screen.queryByTestId(`${TOGGLE}-NORMAL`)).toBeNull();
    expect(screen.queryAllByRole("radiogroup")).toHaveLength(0);
  });

  it("still gets the guidance, pointing at a boosted deal", async () => {
    await openCompose("NORMAL");
    const note = await screen.findByTestId(GUIDANCE);
    expect(note.textContent).toMatch(/auto-warm-up is\s+not included/i);
    expect(note.textContent).toMatch(/boosted UGC deal/i);
  });

  it("never quotes a price — API posting is free on every plan", async () => {
    await openCompose("NORMAL");
    await selectAccount();
    expect(screen.queryByTestId(COST_LABEL)).toBeNull();
  });
});
