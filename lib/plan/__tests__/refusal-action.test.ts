/**
 * `planRefusalAction` — the shared decision "does this refusal have a way out,
 * and where does it go".
 *
 * WHY THIS FILE EXISTS. Before this helper, `upgradeRequired: true` was
 * returned by six creation routes and read by ONE production component (the
 * join wizard), and `nextHref` — sent by the accounts gate — was read by none
 * at all. A creator hit a wall and was handed a sentence. These tests pin the
 * mapping so a surface can never quietly stop having an exit.
 */
import { describe, it, expect } from "vitest";
import { planRefusalAction, PLAN_BILLING_HREF } from "@/lib/plan/refusal-action";
import { LINKED_ACCOUNT_CAMPAIGN_REFUSAL } from "@/lib/posts/require-linked-account-campaign";

describe("planRefusalAction · upgradeRequired", () => {
  it("turns the six routes' `{ upgradeRequired: true }` into a /pricing route", () => {
    const action = planRefusalAction({
      error: "Campaign limit reached.",
      upgradeRequired: true,
    });
    expect(action).toEqual({ href: "/pricing", label: "Choose a plan" });
  });

  it("ignores a non-`true` upgradeRequired (a truthy string is not the contract)", () => {
    expect(planRefusalAction({ upgradeRequired: "yes" })).toBeNull();
    expect(planRefusalAction({ upgradeRequired: 1 })).toBeNull();
  });
});

describe("planRefusalAction · TRIAL_* codes", () => {
  it("routes a TRIAL_EDIT_LIMIT refusal to /pricing even without upgradeRequired", () => {
    expect(planRefusalAction({ code: "TRIAL_EDIT_LIMIT" })).toEqual({
      href: "/pricing",
      label: "Choose a plan",
    });
  });

  it("routes TRIAL_BOOST_CAP the same way — the family is matched, not a list", () => {
    expect(planRefusalAction({ code: "TRIAL_BOOST_CAP" })?.href).toBe("/pricing");
  });

  it("does not fire on a code that merely CONTAINS the word trial", () => {
    // Prefix, not substring: `NOT_A_TRIAL_THING` is a different refusal.
    expect(planRefusalAction({ code: "NOT_A_TRIAL_THING" })).toBeNull();
  });
});

describe("planRefusalAction · nextHref wins", () => {
  it("uses the accounts gate's own /campaigns route, never a plan upsell", () => {
    // THE REGRESSION THIS PINS: selling a plan to a creator whose plan is fine
    // and whose actual problem is an unlinked account would be a second dead
    // end, not a fix. The route said where to go; it wins.
    const action = planRefusalAction(LINKED_ACCOUNT_CAMPAIGN_REFUSAL);
    expect(action).toEqual({ href: "/campaigns", label: "Set up a campaign" });
  });

  it("beats upgradeRequired when both are present", () => {
    expect(
      planRefusalAction({ nextHref: "/campaigns", upgradeRequired: true })?.href,
    ).toBe("/campaigns");
  });

  it("gives an unrecognised but valid in-app path a generic label rather than no exit", () => {
    expect(planRefusalAction({ nextHref: "/somewhere/new" })).toEqual({
      href: "/somewhere/new",
      label: "Continue",
    });
  });

  it("labels a path carrying a query string by its pathname", () => {
    expect(planRefusalAction({ nextHref: "/pricing?from=composer" })?.label).toBe(
      "Choose a plan",
    );
  });

  it("labels /billing as Manage billing — the exit a downgrade refusal now carries", () => {
    expect(planRefusalAction({ nextHref: "/billing" })).toEqual({
      href: "/billing",
      label: "Manage billing",
    });
  });
});

describe("planRefusalAction · a wire value is untrusted", () => {
  it("drops an absolute URL — the product's error UI is not an open redirect", () => {
    expect(planRefusalAction({ nextHref: "https://evil.example/pay" })).toBeNull();
  });

  it("drops a protocol-relative URL", () => {
    expect(planRefusalAction({ nextHref: "//evil.example" })).toBeNull();
  });

  it("drops a relative path that is not rooted", () => {
    expect(planRefusalAction({ nextHref: "pricing" })).toBeNull();
  });

  it("still finds the upgrade route when nextHref is rejected but upgradeRequired is set", () => {
    // Fail-SAFE: a poisoned href must cost the creator the link, not the exit.
    expect(
      planRefusalAction({
        nextHref: "https://evil.example",
        upgradeRequired: true,
      })?.href,
    ).toBe("/pricing");
  });
});

describe("planRefusalAction · refusals that name no route", () => {
  it("returns null for an ordinary error, so no fake exit is rendered", () => {
    expect(planRefusalAction({ error: "Invalid JSON" })).toBeNull();
  });

  it("tolerates null, undefined, a string body and an array", () => {
    expect(planRefusalAction(null)).toBeNull();
    expect(planRefusalAction(undefined)).toBeNull();
    expect(planRefusalAction("nope")).toBeNull();
    expect(planRefusalAction([])).toBeNull();
  });
});

describe("planRefusalAction · /billing is a real page", () => {
  it("keeps nextHref=/billing on the billing page", () => {
    expect(planRefusalAction({ nextHref: "/billing" })).toEqual({
      href: PLAN_BILLING_HREF,
      label: "Manage billing",
    });
    expect(PLAN_BILLING_HREF).toBe("/billing");
  });

  it("keeps /billing?from=gate on the billing page", () => {
    expect(planRefusalAction({ nextHref: "/billing?from=gate" })?.href).toBe(
      "/billing?from=gate",
    );
  });
});
