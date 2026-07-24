// @vitest-environment jsdom
/**
 * Brand Payments page — the shared PayStructureForm swap (pay-structure
 * unification).
 *
 * The page's hand-rolled Payment Structure editor was replaced by the polished
 * shared component (owner: "on the brand side this shit is ugly as fuck — bring
 * the component over from the creator side"). The swap moved the pay drafts OUT
 * of the page and into the form, which means the page's "Save Payment Settings"
 * button now drives the form and MERGES the program-level fields back in.
 *
 * That merge is the money-critical seam these tests pin. The lie they go red
 * against: a swap that silently DROPS a field the old editor used to save.
 * cpmMode (ADD vs REPLACE), tierEvaluationMode and the CPM rate-tier rows are
 * edited under the shared component's "Advanced CPM" disclosure, collapsed by
 * default — so they must both round-trip untouched AND be reachable/editable
 * from here. Dropping them would let the server fall back to its defaults and
 * re-price creators; hiding them with no editor anywhere would strand a
 * campaign on REPLACE / COMBINED_FLAT permanently.
 *
 * Also pinned: the two NEW lanes (retainer, view counting) reach the PATCH
 * body, the pay-cycle cadence + maturity-window sections stay untouched by the
 * swap, and an invalid pay draft blocks the save instead of PATCHing garbage.
 *
 * Deterministic: all network is stubbed, no DB/Redis.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";
import BrandPaymentsPage from "@/app/brand/payments/page";

// framer-motion passthrough — cached per tag so re-renders never remount the
// subtree and wipe controlled input state.
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        function Motion({ children, ...props }: Record<string, unknown>) {
          const {
            initial: _i,
            animate: _a,
            exit: _e,
            transition: _t,
            whileHover: _wh,
            whileTap: _wt,
            layout: _l,
            ...rest
          } = props as Record<string, unknown>;
          return React.createElement(tag, rest, children as never);
        },
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy(
      {},
      { get: (_target, key: string) => passthrough(String(key)) },
    ),
  };
});

/**
 * A fully-configured campaign: a live CPM lane with tiers and a non-default
 * cpmMode/tierEvaluationMode, view bonuses in ADD mode, a retainer, COMBINED
 * aggregation, an explicit freeze window, and a weekly pay cycle. Everything
 * here must survive a save.
 */
const LOADED_SETTINGS = {
  paymentPerVideo: 12,
  basePayMinViews: 1000,
  viewBonuses: [{ views: 10_000, bonus: 50 }],
  viewBonusMode: "ADD",
  cpmRate: 2.5,
  cpmViewUnit: 1000,
  cpmCapViews: 500_000,
  cpmMinViews: 5000,
  cpmTiers: [
    { views: 100_000, ratePerUnit: 3 },
    // An unfinished row (threshold 0) — dropped on save, as before the swap.
    { views: 0, ratePerUnit: 9 },
  ],
  cpmMode: "REPLACE",
  tierEvaluationMode: "COMBINED_BRACKETED",
  payCycleFrequency: "WEEKLY",
  payCycleAnchorWeekday: 3,
  viewAggregationMode: "COMBINED",
  viewFreezeDays: 30,
  retainerEnabled: true,
  retainerAmount: 250,
  cyclePayoutMode: "MATURITY_WINDOW",
  maturityWindowDays: 21,
};

let patchBodies: Record<string, unknown>[];

function stubFetch(settings: unknown = LOADED_SETTINGS) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const json = (body: unknown) =>
      ({ ok: true, json: async () => body }) as unknown as Response;

    if ((init?.method ?? "GET") === "PATCH" && url.startsWith("/api/brand/campaign")) {
      patchBodies.push(JSON.parse(String(init?.body ?? "{}")));
      return json({});
    }
    // Plural list endpoint must match BEFORE the singular settings endpoint.
    if (url.startsWith("/api/brand/campaigns")) return json([]);
    if (url.startsWith("/api/brand/campaign")) return json(settings);
    if (url.startsWith("/api/brand/payments")) {
      return json({
        payments: [],
        summary: { totalPaid: 0, totalPending: 0, totalFailed: 0 },
      });
    }
    if (url.startsWith("/api/brand/pay-cycles")) return json([]);
    if (url.startsWith("/api/brand/creators")) return json({ creators: [] });
    return json({});
  });
}

function renderPage() {
  return render(
    <ToastProvider>
      <BrandPaymentsPage />
    </ToastProvider>,
  );
}

/** Waits for the settings form to mount (it is gated on !settingsLoading). */
async function waitForForm() {
  await screen.findByLabelText("Base pay per video");
}

async function save() {
  fireEvent.click(screen.getByRole("button", { name: /save payment settings/i }));
  await waitFor(() => expect(patchBodies.length).toBeGreaterThan(0));
  return patchBodies[0];
}

beforeEach(() => {
  patchBodies = [];
  vi.stubGlobal("fetch", stubFetch());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("BrandPaymentsPage — Payment Structure uses the shared PayStructureForm", () => {
  it("renders the shared component's lanes, seeded from the loaded settings", async () => {
    renderPage();
    await waitForForm();

    expect((screen.getByLabelText("Base pay per video") as HTMLInputElement).value).toBe("12");
    expect(
      (screen.getByLabelText("Minimum views for base pay") as HTMLInputElement).value,
    ).toBe("1000");
    expect(screen.getByRole("button", { name: "CPM" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect((screen.getByLabelText("CPM rate") as HTMLInputElement).value).toBe("2.5");
    // The two NEW lanes.
    expect(screen.getByRole("button", { name: "Retainer" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect((screen.getByLabelText("Retainer amount") as HTMLInputElement).value).toBe("250");
    expect(
      screen.getByRole("button", { name: "Combine platforms" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect((screen.getByLabelText("View freeze days") as HTMLInputElement).value).toBe("30");
  });

  it("the form renders no Save row of its own — the page's button owns the save", async () => {
    renderPage();
    await waitForForm();
    // renderActions returns null, so the shared component's default
    // Cancel/Save row must not appear next to the page's own button.
    expect(screen.queryByRole("button", { name: /^Save$/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: /save payment settings/i }),
    ).toBeInTheDocument();
  });
});

describe("BrandPaymentsPage — the save preserves every field the old editor saved", () => {
  it("carries cpmMode + tierEvaluationMode + CPM tiers through unchanged when untouched", async () => {
    // These three are EDITABLE under the "Advanced CPM" disclosure (see the
    // sibling describe below). Saving without opening it must still round-trip
    // them: a swap that dropped them would let the server fall back to its own
    // defaults (ADD / PER_VIDEO) and re-price every creator on the campaign.
    renderPage();
    await waitForForm();
    const body = await save();

    expect(body.cpmMode).toBe("REPLACE");
    expect(body.tierEvaluationMode).toBe("COMBINED_BRACKETED");
    // Unfinished rows (threshold 0) are dropped, exactly as before the swap.
    expect(body.cpmTiers).toEqual([{ views: 100_000, ratePerUnit: 3 }]);
  });

  it("carries the pay-cycle cadence + anchors and the maturity window through untouched", async () => {
    // Program-level sections the swap explicitly did not touch.
    renderPage();
    await waitForForm();
    const body = await save();

    expect(body.payCycleFrequency).toBe("WEEKLY");
    expect(body.payCycleAnchorWeekday).toBe(3);
    expect(body.cyclePayoutMode).toBe("MATURITY_WINDOW");
    expect(body.maturityWindowDays).toBe(21);
  });

  it("sends the form's own pay lanes: base pay, CPM values and view bonuses", async () => {
    renderPage();
    await waitForForm();
    const body = await save();

    expect(body.paymentPerVideo).toBe(12);
    expect(body.basePayMinViews).toBe(1000);
    expect(body.cpmRate).toBe(2.5);
    expect(body.cpmViewUnit).toBe(1000);
    expect(body.cpmCapViews).toBe(500_000);
    expect(body.cpmMinViews).toBe(5000);
    expect(body.viewBonuses).toEqual([{ views: 10_000, bonus: 50 }]);
    expect(body.viewBonusMode).toBe("ADD");
  });

  it("sends the two NEW lanes: retainer + view-counting rules", async () => {
    renderPage();
    await waitForForm();
    const body = await save();

    expect(body.retainerEnabled).toBe(true);
    expect(body.retainerAmount).toBe(250);
    expect(body.viewAggregationMode).toBe("COMBINED");
    expect(body.viewFreezeDays).toBe(30);
  });

  it("an edit in the shared form reaches the PATCH body", async () => {
    renderPage();
    await waitForForm();
    fireEvent.change(screen.getByLabelText("Base pay per video"), {
      target: { value: "40" },
    });
    fireEvent.change(screen.getByLabelText("Retainer amount"), {
      target: { value: "600" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Highest platform" }));
    const body = await save();

    expect(body.paymentPerVideo).toBe(40);
    expect(body.retainerAmount).toBe(600);
    expect(body.viewAggregationMode).toBe("HIGHEST");
  });

  it("turning the retainer OFF clears the amount server-side too", async () => {
    renderPage();
    await waitForForm();
    fireEvent.click(screen.getByRole("button", { name: "Retainer" })); // ON → OFF
    const body = await save();

    expect(body.retainerEnabled).toBe(false);
    expect(body.retainerAmount).toBeNull();
  });

  it("turning the CPM lane OFF clears the whole CPM lane and resets tier evaluation", async () => {
    renderPage();
    await waitForForm();
    fireEvent.click(screen.getByRole("button", { name: "CPM" })); // ON → OFF
    const body = await save();

    expect(body.cpmRate).toBeNull();
    expect(body.cpmTiers).toEqual([]);
    expect(body.cpmCapViews).toBeNull();
    expect(body.cpmMinViews).toBeNull();
    // The evaluation mode only means anything for a live tier lane — leaving
    // COMBINED_BRACKETED behind would misprice a later CPM setup.
    expect(body.tierEvaluationMode).toBe("PER_VIDEO");
  });

  it("an invalid pay draft blocks the save entirely — no PATCH at all", async () => {
    renderPage();
    await waitForForm();
    fireEvent.change(screen.getByLabelText("View freeze days"), {
      target: { value: "999" }, // above the 365-day admin bound
    });
    fireEvent.click(
      screen.getByRole("button", { name: /save payment settings/i }),
    );
    // Give any in-flight promise a turn; the body list must stay empty.
    await Promise.resolve();
    expect(patchBodies).toHaveLength(0);
    expect(
      screen.getByText(/View freeze must be a whole number of days/i),
    ).toBeInTheDocument();
  });
});

/**
 * B1 — the three money-affecting CPM settings (cpmMode, tierEvaluationMode and
 * the CPM rate-tier rows) had NO editor anywhere in the product after the
 * hand-rolled editors were deleted: a campaign saved on REPLACE or
 * COMBINED_FLAT could never be brought back. They now live under an "Advanced
 * CPM" disclosure, collapsed by default so the common case stays clean.
 */
describe("BrandPaymentsPage — Advanced CPM is editable (B1)", () => {
  const openAdvanced = () =>
    fireEvent.click(screen.getByRole("button", { name: /advanced cpm/i }));

  it("keeps the disclosure COLLAPSED by default but summarises the non-default config", async () => {
    renderPage();
    await waitForForm();

    const trigger = screen.getByRole("button", { name: /advanced cpm/i });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    // Nothing inside it is reachable while collapsed…
    expect(screen.queryByLabelText("CPM tier views threshold")).toBeNull();
    expect(screen.queryByRole("group", { name: "CPM mode" })).toBeNull();
    // …but a campaign PRICED on the advanced settings still says so on the
    // closed trigger, so the money config is never invisible.
    expect(trigger).toHaveTextContent("1 rate tier");
    expect(trigger).toHaveTextContent("higher of the two");
    expect(trigger).toHaveTextContent("combined brackets");
  });

  it("exposes cpmMode, the tier rows and tierEvaluationMode once expanded, seeded from the loaded settings", async () => {
    renderPage();
    await waitForForm();
    openAdvanced();

    expect(
      screen.getByRole("button", { name: /advanced cpm/i }),
    ).toHaveAttribute("aria-expanded", "true");

    // cpmMode — REPLACE is the loaded value.
    expect(
      screen.getByRole("button", { name: "Higher of the two" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Adds on top" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    // Tier rows — BOTH loaded rows are editable, including the unfinished one
    // (threshold 0 renders blank; it is dropped at submit, not at seed).
    const thresholds = screen.getAllByLabelText(
      "CPM tier views threshold",
    ) as HTMLInputElement[];
    expect(thresholds).toHaveLength(2);
    expect(thresholds[0].value).toBe("100000");
    expect(
      (screen.getAllByLabelText("CPM tier rate per unit")[0] as HTMLInputElement).value,
    ).toBe("3");

    // tierEvaluationMode — COMBINED_BRACKETED is the loaded value.
    expect(
      screen.getByRole("button", { name: /Combined — brackets/ }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("a cpmMode edit reaches the PATCH body — REPLACE is escapable again", async () => {
    // The exact defect: before this surface existed, a campaign saved on
    // REPLACE was stuck there forever with no control anywhere.
    renderPage();
    await waitForForm();
    openAdvanced();
    fireEvent.click(screen.getByRole("button", { name: "Adds on top" }));
    const body = await save();

    expect(body.cpmMode).toBe("ADD");
  });

  it("a tierEvaluationMode edit reaches the PATCH body — COMBINED_FLAT is escapable", async () => {
    renderPage();
    await waitForForm();
    openAdvanced();
    fireEvent.click(screen.getByRole("button", { name: /Combined — flat/ }));
    const first = await save();
    expect(first.tierEvaluationMode).toBe("COMBINED_FLAT");

    // …and back out of it. (A successful save remounts the form against the
    // re-fetched settings — M2 — so the disclosure has to be reopened.)
    openAdvanced();
    fireEvent.click(screen.getByRole("button", { name: /Per video/ }));
    fireEvent.click(screen.getByRole("button", { name: /save payment settings/i }));
    await waitFor(() => expect(patchBodies.length).toBeGreaterThan(1));
    expect(patchBodies[1].tierEvaluationMode).toBe("PER_VIDEO");
  });

  it("adding and editing CPM tier rows reaches the PATCH body", async () => {
    renderPage();
    await waitForForm();
    openAdvanced();

    fireEvent.click(screen.getByRole("button", { name: "Add CPM tier" }));
    const thresholds = screen.getAllByLabelText(
      "CPM tier views threshold",
    ) as HTMLInputElement[];
    expect(thresholds).toHaveLength(3);
    fireEvent.change(thresholds[2], { target: { value: "250000" } });
    fireEvent.change(
      screen.getAllByLabelText("CPM tier rate per unit")[2],
      { target: { value: "5" } },
    );
    const body = await save();

    // The unfinished seeded row (threshold 0) is still dropped; the new row rides.
    expect(body.cpmTiers).toEqual([
      { views: 100_000, ratePerUnit: 3 },
      { views: 250_000, ratePerUnit: 5 },
    ]);
  });

  it("removing a CPM tier row drops it from the PATCH body", async () => {
    renderPage();
    await waitForForm();
    openAdvanced();

    expect(screen.getAllByLabelText("Remove CPM tier")).toHaveLength(2);
    fireEvent.click(screen.getAllByLabelText("Remove CPM tier")[0]); // the 100k row
    expect(screen.getAllByLabelText("Remove CPM tier")).toHaveLength(1);
    const body = await save();

    // Only the unfinished row is left, and unfinished rows are dropped — so the
    // schedule is genuinely emptied rather than resurrecting the removed tier.
    expect(body.cpmTiers).toEqual([]);
  });

  it("rejects duplicate tier thresholds and force-opens the disclosure holding the bad row", async () => {
    renderPage();
    await waitForForm();
    openAdvanced();
    fireEvent.click(screen.getByRole("button", { name: "Add CPM tier" }));
    const thresholds = screen.getAllByLabelText(
      "CPM tier views threshold",
    ) as HTMLInputElement[];
    fireEvent.change(thresholds[2], { target: { value: "100000" } }); // dupe of row 1
    fireEvent.change(
      screen.getAllByLabelText("CPM tier rate per unit")[2],
      { target: { value: "5" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /save payment settings/i }));
    await Promise.resolve();

    expect(patchBodies).toHaveLength(0);
    expect(
      screen.getByText(/Each CPM tier needs a different views threshold/i),
    ).toBeInTheDocument();
    // The blocking field must be VISIBLE — collapsing the disclosure while it
    // holds the only invalid input would leave the message pointing nowhere.
    expect(
      screen.getByRole("button", { name: /advanced cpm/i }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("hides the whole disclosure when the CPM lane is off — nothing to advance", async () => {
    renderPage();
    await waitForForm();
    fireEvent.click(screen.getByRole("button", { name: "CPM" })); // ON → OFF
    expect(screen.queryByRole("button", { name: /advanced cpm/i })).toBeNull();
  });
});

/**
 * M2 — the page used to infer the CPM lane's state from a KEY'S ABSENCE
 * (`const cpmOn = !("cpmTiers" in payBody)`) and merge the preserved CPM fields
 * out of a `paymentSettings` object fetched ONCE at mount. So: turn CPM off,
 * Save (the server clears the tiers), turn CPM back on, Save again — and the
 * stale mount-time settings put the DELETED tiers, cap and minimum back on the
 * wire. Money: a brand that removed a $3/1k tier keeps paying it.
 *
 * The fix has two halves and this test needs BOTH: the form is authoritative
 * for every pay field (so no key-presence inference is possible), AND a
 * successful save re-fetches the settings and remounts the form against them.
 *
 * Needs a STATEFUL stub — the defect only appears when the server actually
 * persists the first save.
 */
describe("BrandPaymentsPage — CPM off → save → on → save cannot resurrect (M2)", () => {
  function stubStatefulFetch() {
    let stored: Record<string, unknown> = { ...LOADED_SETTINGS };
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const json = (body: unknown) =>
        ({ ok: true, json: async () => body }) as unknown as Response;

      if ((init?.method ?? "GET") === "PATCH" && url.startsWith("/api/brand/campaign")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        patchBodies.push(body);
        stored = { ...stored, ...body }; // the server persists what it's sent
        return json({});
      }
      if (url.startsWith("/api/brand/campaigns")) return json([]);
      if (url.startsWith("/api/brand/campaign")) return json(stored);
      if (url.startsWith("/api/brand/payments")) {
        return json({
          payments: [],
          summary: { totalPaid: 0, totalPending: 0, totalFailed: 0 },
        });
      }
      if (url.startsWith("/api/brand/pay-cycles")) return json([]);
      if (url.startsWith("/api/brand/creators")) return json({ creators: [] });
      return json({});
    });
  }

  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", stubStatefulFetch());
  });

  it("re-enabling CPM after a clearing save does not bring the deleted tiers, cap or minimum back", async () => {
    renderPage();
    await waitForForm();

    // 1. Turn the CPM lane OFF and save. The whole lane clears server-side.
    fireEvent.click(screen.getByRole("button", { name: "CPM" }));
    const first = await save();
    expect(first.cpmRate).toBeNull();
    expect(first.cpmTiers).toEqual([]);
    expect(first.cpmCapViews).toBeNull();
    expect(first.cpmMinViews).toBeNull();

    // 2. The form must now be showing the CLEARED server state, not the
    //    mount-time snapshot — i.e. the CPM lane reads as off.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "CPM" })).toHaveAttribute(
        "aria-pressed",
        "false",
      ),
    );

    // 3. Turn CPM back on with a fresh rate and save again.
    fireEvent.click(screen.getByRole("button", { name: "CPM" }));
    fireEvent.change(screen.getByLabelText("CPM rate"), {
      target: { value: "1.25" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save payment settings/i }));
    await waitFor(() => expect(patchBodies.length).toBeGreaterThan(1));
    const second = patchBodies[1];

    expect(second.cpmRate).toBe(1.25);
    // THE REGRESSION: these three came back from the stale mount-time settings.
    expect(second.cpmTiers).toEqual([]);
    expect(second.cpmCapViews).toBeNull();
    expect(second.cpmMinViews).toBeNull();
  });

  it("re-reads the saved settings after every save, so a second save is not built on a stale snapshot", async () => {
    renderPage();
    await waitForForm();

    fireEvent.change(screen.getByLabelText("Base pay per video"), {
      target: { value: "40" },
    });
    const first = await save();
    expect(first.paymentPerVideo).toBe(40);

    // The remounted form reflects the SAVED value, not the mount-time 12.
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Base pay per video") as HTMLInputElement).value,
      ).toBe("40"),
    );
  });
});

