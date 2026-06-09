// @vitest-environment jsdom
/**
 * Component tests for CreatorPaymentCustomizeCard — per-field override
 * nullness (Codex MEDIUM "Override Resolution Semantics" + Bugbot
 * "Customize save freezes inherited fields", PR #280).
 *
 * The card seeds its drafts from EFFECTIVE values for display, so saving
 * must NOT convert inherited fields into explicit overrides: a field is sent
 * as an explicit value ONLY when it was already explicitly overridden or the
 * brand changed it in this session. null = "inherit the campaign value" on
 * the server (lib/pay-overrides.ts), so:
 *
 *   - open → save with nothing changed → EVERY field is null (zero override
 *     fields; the server deletes the no-op row);
 *   - a partial override (base pay only) → save unchanged keeps ONLY that
 *     field explicit — its sibling min-views stays null/inheriting;
 *   - editing one field in a Custom section sends ONLY that field explicit.
 *
 * useToast is mocked module-level (the real one needs the app-shell
 * provider); fetch is stubbed per-test.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => state.toast,
}));

import { CreatorPaymentCustomizeCard } from "@/components/brand/CreatorPaymentCustomizeCard";

const CREATOR_ID = "creator-1";

interface PayFields {
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: { views: number; bonus: number }[];
  viewBonusMode: string;
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: { views: number; ratePerUnit: number }[];
}

const CAMPAIGN_DEFAULTS: PayFields = {
  paymentPerVideo: 25,
  basePayMinViews: 10_000,
  viewBonuses: [{ views: 100_000, bonus: 150 }],
  viewBonusMode: "ADD",
  cpmRate: 2,
  cpmViewUnit: 1000,
  cpmCapViews: 500_000,
  cpmTiers: [{ views: 500_000, ratePerUnit: 1.5 }],
};

type OverrideFields = {
  [K in keyof PayFields]: PayFields[K] | null;
};

function overrideResponse(override: OverrideFields | null) {
  const effective: PayFields = { ...CAMPAIGN_DEFAULTS };
  if (override) {
    for (const key of Object.keys(override) as (keyof PayFields)[]) {
      const v = override[key];
      if (v !== null) {
        (effective as unknown as Record<string, unknown>)[key] = v;
      }
    }
  }
  return { campaignDefaults: CAMPAIGN_DEFAULTS, override, effective };
}

/**
 * Stub fetch: GET returns `getBody`, PUT echoes a valid OverrideResponse and
 * records its parsed JSON body into `putBodies`.
 */
function stubFetch(
  getBody: ReturnType<typeof overrideResponse>,
  putBodies: unknown[],
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        putBodies.push(JSON.parse(String(init.body)));
        return { ok: true, json: async () => getBody };
      }
      return { ok: true, json: async () => getBody };
    }),
  );
}

async function renderCard() {
  render(<CreatorPaymentCustomizeCard creatorId={CREATOR_ID} />);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: /save payment for this creator/i }),
    ).toBeDefined(),
  );
}

async function clickSave(putBodies: unknown[]) {
  fireEvent.click(
    screen.getByRole("button", { name: /save payment for this creator/i }),
  );
  await waitFor(() => expect(putBodies.length).toBe(1));
  return putBodies[0] as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("CreatorPaymentCustomizeCard — per-field override nullness", () => {
  it("open → save with nothing changed sends ZERO override fields (all null)", async () => {
    const putBodies: unknown[] = [];
    stubFetch(overrideResponse(null), putBodies);
    await renderCard();

    const body = await clickSave(putBodies);

    // Every field must be null = "inherit" — the server deletes the no-op
    // row, so the creator stays on campaign defaults with NO frozen copies.
    expect(body).toEqual({
      paymentPerVideo: null,
      basePayMinViews: null,
      cpmRate: null,
      cpmViewUnit: null,
      cpmCapViews: null,
      cpmTiers: null,
      viewBonusMode: null,
      viewBonuses: null,
    });
  });

  it("partial override (base pay only): save-unchanged keeps ONLY that field — min-views stays inheriting", async () => {
    const putBodies: unknown[] = [];
    stubFetch(
      overrideResponse({
        paymentPerVideo: 50,
        basePayMinViews: null,
        viewBonuses: null,
        viewBonusMode: null,
        cpmRate: null,
        cpmViewUnit: null,
        cpmCapViews: null,
        cpmTiers: null,
      }),
      putBodies,
    );
    await renderCard();

    const body = await clickSave(putBodies);

    // The explicit override survives…
    expect(body.paymentPerVideo).toBe(50);
    // …but the inherited sibling (seeded from the EFFECTIVE campaign value
    // 10,000) must stay null — a save must never freeze it as an override.
    expect(body.basePayMinViews).toBeNull();
    // Untouched sections reset/stay inherited.
    expect(body.cpmRate).toBeNull();
    expect(body.cpmViewUnit).toBeNull();
    expect(body.cpmCapViews).toBeNull();
    expect(body.cpmTiers).toBeNull();
    expect(body.viewBonusMode).toBeNull();
    expect(body.viewBonuses).toBeNull();
  });

  it("editing ONE field in a freshly-customized section sends only that field explicit", async () => {
    const putBodies: unknown[] = [];
    stubFetch(overrideResponse(null), putBodies);
    await renderCard();

    // Toggle the BASE section to Custom (first of the three section toggles).
    fireEvent.click(screen.getAllByRole("button", { name: "Custom" })[0]);
    // Edit ONLY the pay-per-video draft (placeholder "0.00" is unique while
    // just the base section is custom).
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "40" },
    });

    const body = await clickSave(putBodies);

    expect(body.paymentPerVideo).toBe(40); // changed → explicit
    expect(body.basePayMinViews).toBeNull(); // untouched → keeps inheriting
    expect(body.viewBonuses).toBeNull();
    expect(body.cpmRate).toBeNull();
  });

  it("explicit disable still works: clearing a previously-overridden value sends 0, not null", async () => {
    const putBodies: unknown[] = [];
    stubFetch(
      overrideResponse({
        paymentPerVideo: 50,
        basePayMinViews: null,
        viewBonuses: null,
        viewBonusMode: null,
        cpmRate: null,
        cpmViewUnit: null,
        cpmCapViews: null,
        cpmTiers: null,
      }),
      putBodies,
    );
    await renderCard();

    // Base section is already Custom (override present). Zero out the rate.
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "0" },
    });

    const body = await clickSave(putBodies);

    // 0 = "explicitly no base pay" (the field WAS explicit), never "inherit".
    expect(body.paymentPerVideo).toBe(0);
    expect(body.basePayMinViews).toBeNull();
  });

  it("toggling a section back to Campaign default resets its fields to null", async () => {
    const putBodies: unknown[] = [];
    stubFetch(
      overrideResponse({
        paymentPerVideo: 50,
        basePayMinViews: 5000,
        viewBonuses: null,
        viewBonusMode: null,
        cpmRate: null,
        cpmViewUnit: null,
        cpmCapViews: null,
        cpmTiers: null,
      }),
      putBodies,
    );
    await renderCard();

    // Base section seeded as Custom; flip it back to Campaign default.
    fireEvent.click(screen.getAllByRole("button", { name: "Campaign default" })[0]);

    const body = await clickSave(putBodies);

    expect(body.paymentPerVideo).toBeNull();
    expect(body.basePayMinViews).toBeNull();
  });
});
