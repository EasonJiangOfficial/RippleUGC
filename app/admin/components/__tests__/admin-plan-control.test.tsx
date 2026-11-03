// @vitest-environment jsdom
/**
 * ═══ THE ADMIN PLAN CONTROL ═══════════════════════════════════════════════
 *
 * Owner complaint this pins, verbatim: *"The user is switching between
 * different plans, and that shit is still on the old plans."*
 *
 * The panel had FOUR plan badges and not one of them could reach LITE:
 *
 *   app/admin/page.tsx:375           `{FREE:"PRO",PRO:"MAX",MAX:"ADMIN",ADMIN:"FREE"}`
 *   AdminManageTab.tsx:284           colour ternary, no LITE case
 *   AdminManageTab.tsx:286           tooltip promising FREE→PRO, PRO→ADMIN
 *   AdminStatsTab.tsx:930            tooltip from `adminPlanCycleTitle` (FREE→LITE)
 *                                     while the CLICK ran FREE→PRO
 *   AdminDebugTab.tsx:115            colours only PRO
 *   AdminDebugArchive.tsx:139        neutral pill, no colour at all
 *
 * These tests assert the RULES the shared control enforces, not its markup.
 */
import { describe, it, expect, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import {
  AdminPlanControl,
  AdminPlanBadge,
  planOptionDisabledReason,
} from "@/app/admin/components/AdminPlanControl";
import { PLAN_TIERS } from "@/lib/plan-tiers";
import { adminPlanBadgeClass } from "@/app/admin/plan-cycle";
import {
  closeOptions,
  openOptions,
  pickOption,
  selectedText,
} from "@/__tests__/helpers/select-field";

function renderControl(
  over: Partial<React.ComponentProps<typeof AdminPlanControl>> = {},
) {
  const onSelect = vi.fn();
  render(
    <AdminPlanControl
      plan="MAX"
      userId="u-1"
      userLabel="creator@example.com"
      onSelect={onSelect}
      {...over}
    />,
  );
  return { onSelect };
}

/**
 * Owner 2026-10-29 ("the ui need to match"): the native <select> is now the
 * app's SelectField, so options exist only while the menu is open. Each
 * option's tier is the first word of its label ("PRO (cancel in Stripe
 * first)" -> PRO). Opens, reads, closes.
 */
type Opt = { tier: string; disabled: boolean };
function readOptions(): Opt[] {
  const opts = openOptions(screen.getByTestId("admin-plan-select-u-1")).map((o) => ({
    tier: (o.textContent ?? "").trim().split(" ")[0],
    disabled: o.getAttribute("aria-disabled") === "true",
  }));
  closeOptions();
  return opts;
}
function optionTexts(): string[] {
  return readOptions().map((o) => o.tier);
}

describe("AdminPlanControl — every sold tier is reachable", () => {
  it("offers EVERY tier in the canonical union, LITE included", () => {
    renderControl({ plan: "MAX" });
    // The whole point: LITE is Ripple V2's entry PAID tier and no admin
    // control could reach it. `PLAN_TIERS` is the one union, so this also
    // fails if a future tier is added to the schema and forgotten here.
    expect(optionTexts()).toEqual([...PLAN_TIERS]);
    expect(optionTexts()).toContain("LITE");
  });

  it("reaches LITE from MAX in ONE interaction, not four", async () => {
    // Under the old cycle MAX→LITE was MAX→ADMIN→FREE→LITE: three live,
    // Stripe-affecting writes to land on the fourth.
    const { onSelect } = renderControl({ plan: "MAX" });
    await pickOption(screen.getByTestId("admin-plan-select-u-1"), "LITE");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("LITE");
  });

  // Behaviour, not layer: Radix's controlled state already drops a pick of the
  // current value, and AdminPlanControl's `next === plan` guard backs it up.
  // This pins the observable rule (no write) whichever layer enforces it.
  it("never fires for a no-op re-selection of the current tier", async () => {
    const { onSelect } = renderControl({ plan: "PRO" });
    await pickOption(screen.getByTestId("admin-plan-select-u-1"), "PRO");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("keeps an unknown/legacy plan visible instead of snapping to FREE", () => {
    // plan-cycle.ts's rule, preserved: a stray interaction on a legacy row
    // must never silently downgrade a paying customer.
    renderControl({ plan: "ULTRA" });
    const select = screen.getByTestId("admin-plan-select-u-1");
    expect(selectedText(select)).toBe("ULTRA (legacy tier)");
    expect(optionTexts()).toContain("ULTRA");
  });
});

describe("AdminPlanControl — a real Stripe payer's paid tiers are not offered", () => {
  it("disables every paid tier on a row holding a real sub_, and says why", () => {
    // app/api/admin/route.ts refuses ANY non-FREE plan write on a real `sub_`
    // holder with a 409, surfaced as an alert(). Offering those options was
    // offering four buttons that can only ever fail.
    renderControl({ plan: "PRO", hasRealSubscription: true });
    const disabled = readOptions()
      .filter((o) => o.disabled)
      .map((o) => o.tier);
    expect(disabled.sort()).toEqual(["ADMIN", "LITE", "MAX"]);
  });

  it("still offers FREE — the ONE write the server accepts on a payer", () => {
    // FREE is the branch that CANCELS the subscription rather than clobbering
    // its id, and route.ts:690-695 records it as the only in-product way to
    // cancel somebody. Disabling it would remove that capability.
    renderControl({ plan: "MAX", hasRealSubscription: true });
    const free = readOptions().find((o) => o.tier === "FREE");
    expect(free?.disabled).toBe(false);
  });

  it("leaves every tier writable when the id is a sentinel or absent", () => {
    renderControl({ plan: "FREE", hasRealSubscription: false });
    const disabled = readOptions().filter((o) => o.disabled);
    expect(disabled).toHaveLength(0);
  });

  it("planOptionDisabledReason names Stripe, so the operator knows where to go", () => {
    expect(planOptionDisabledReason("MAX", "PRO", true)).toContain("Stripe");
    expect(planOptionDisabledReason("FREE", "PRO", true)).toBeNull();
    expect(planOptionDisabledReason("MAX", "PRO", false)).toBeNull();
  });
});

describe("AdminPlanControl busy — dims, never greys out the tier colour", () => {
  it("keeps the badge colours on the disabled trigger, for every tier", () => {
    // The shared trigger greys any disabled control; a pill mid-write must
    // stay its tier colour (only dimmed). Also pins DISABLED_BADGE_CLASS to
    // adminPlanBadgeClass so the two literal lists cannot drift.
    for (const plan of [...PLAN_TIERS, "ULTRA"]) {
      renderControl({ plan, busy: true });
      const cls = screen.getByTestId("admin-plan-select-u-1").className.split(/\s+/);
      for (const c of adminPlanBadgeClass(plan).split(" ")) {
        expect(cls).toContain(`disabled:${c}`);
      }
      expect(cls.join(" ")).not.toContain("field-disabled-bg");
      expect(cls.join(" ")).not.toContain("text-faint");
      cleanup();
    }
  });
});

describe("AdminPlanBadge — one badge, so no tier is the grey unknown pill", () => {
  it("gives LITE, PRO, MAX and ADMIN each a DISTINCT class", () => {
    // AdminDebugTab coloured only PRO, so LITE, MAX and ADMIN all rendered
    // identically — the tier is the triage signal on that screen.
    const classes = new Set<string>();
    for (const plan of ["LITE", "PRO", "MAX", "ADMIN"]) {
      const { unmount } = render(<AdminPlanBadge plan={plan} />);
      classes.add(screen.getByTestId("admin-plan-badge").className);
      unmount();
    }
    expect(classes.size).toBe(4);
  });

  it("uses semantic tokens only — no raw Tailwind palette (the ratchet)", () => {
    // __tests__/design/no-hardcoded-palette.test.ts records plan-cycle.ts
    // coming OFF the allowlist, and that list may only ever shrink.
    for (const plan of [...PLAN_TIERS, "ULTRA"]) {
      const { unmount } = render(<AdminPlanBadge plan={plan} />);
      const cls = screen.getByTestId("admin-plan-badge").className;
      expect(cls).not.toMatch(/\b(bg|text|border)-(red|blue|green|amber|yellow|purple|indigo|pink|orange|slate|gray|zinc|neutral|stone|emerald|teal|cyan|sky|violet|fuchsia|rose|lime)-\d{2,3}\b/);
      unmount();
    }
  });
});
