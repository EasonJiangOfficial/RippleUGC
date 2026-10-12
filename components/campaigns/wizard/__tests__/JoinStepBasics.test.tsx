// @vitest-environment jsdom
/**
 * JoinStepBasics — the join wizard's CASE-B-ONLY step 1 (name & color).
 *
 * Unlike StepBasics (create wizard, POSTs a brand-new campaign), this step
 * PATCHes an EXISTING replica already seeded from the join response — same
 * onSave/onNext contract as the other editable join-wizard leaves
 * (StepHashtags / StepDailyLimit / StepPay). Adversarial focus: empty/
 * whitespace names must not save or advance, an unchanged name+color must
 * skip the PATCH entirely (no gratuitous write), a real edit must PATCH
 * EXACTLY `{ name, color }` (trimmed, no extra keys — mirrors StepBasics'
 * "never brandId/userId" contract), and a save failure must surface inline
 * without advancing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { JoinStepBasics } from "@/components/campaigns/wizard/JoinStepBasics";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";

/** Matches JoinStepBasicsProps["onSave"] so mock.calls[0][0] types correctly. */
type SaveFn = (
  data: Readonly<Record<string, unknown>>,
) => Promise<string | null>;

function seededCampaign(over: Partial<WizardCampaign> = {}): WizardCampaign {
  return {
    id: "replica-2",
    name: "Solo Run",
    color: "#2563eb",
    brandId: null,
    defaultHashtags: "#seed",
    dailyVideos: 2,
    paymentPerVideo: 10,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMinViews: null,
    cpmMode: "ADD",
    tierEvaluationMode: "PER_VIDEO",
    viewAggregationMode: "HIGHEST",
    viewFreezeDays: null,
    retainerEnabled: false,
    retainerAmount: null,
    flatRateEnabled: false,
    flatRateAmount: null,
    requiredPlatforms: [],
    boostedFacebookCrosspost: true,
    ...over,
  };
}

describe("JoinStepBasics", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("prefills the name and color inputs from the seeded campaign", () => {
    const onSave = vi.fn();
    const onNext = vi.fn();
    render(
      <JoinStepBasics
        campaign={seededCampaign({ name: "Solo Run", color: "#2563eb" })}
        onSave={onSave}
        onNext={onNext}
      />,
    );

    const nameInput = screen.getByLabelText(/UGC deal name/i) as HTMLInputElement;
    expect(nameInput.value).toBe("Solo Run");
    expect(
      screen.getByRole("button", { name: /use color #2563eb/i }),
    ).toBeInTheDocument();
  });

  it("disables Continue and fires no PATCH while the name is empty", async () => {
    const onSave = vi.fn();
    const onNext = vi.fn();
    render(
      <JoinStepBasics campaign={seededCampaign()} onSave={onSave} onNext={onNext} />,
    );

    const nameInput = screen.getByLabelText(/UGC deal name/i);
    await userEvent.clear(nameInput);
    expect(screen.getByRole("button", { name: /continue/i })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: /continue/i }));
    expect(onSave).not.toHaveBeenCalled();
    expect(onNext).not.toHaveBeenCalled();
  });

  it("disables Continue for a whitespace-only name — matches the create wizard's rule", async () => {
    const onSave = vi.fn();
    const onNext = vi.fn();
    render(
      <JoinStepBasics campaign={seededCampaign()} onSave={onSave} onNext={onNext} />,
    );

    const nameInput = screen.getByLabelText(/UGC deal name/i);
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "   ");
    expect(screen.getByRole("button", { name: /continue/i })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));
    expect(onSave).not.toHaveBeenCalled();
    expect(onNext).not.toHaveBeenCalled();
  });

  it("nothing changed (same name + same color) → skips the PATCH entirely, just advances", async () => {
    const onSave = vi.fn();
    const onNext = vi.fn();
    render(
      <JoinStepBasics
        campaign={seededCampaign({ name: "Solo Run", color: "#2563eb" })}
        onSave={onSave}
        onNext={onNext}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: /continue/i }));
    expect(onSave).not.toHaveBeenCalled();
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("a real name edit PATCHes EXACTLY { name, color } trimmed — no extra keys — then advances", async () => {
    const onSave = vi.fn<SaveFn>(async () => null);
    const onNext = vi.fn();
    render(
      <JoinStepBasics
        campaign={seededCampaign({ name: "Solo Run", color: "#2563eb" })}
        onSave={onSave}
        onNext={onNext}
      />,
    );

    const nameInput = screen.getByLabelText(/UGC deal name/i);
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "  Renamed Run  ");
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledTimes(1);
    const payload = onSave.mock.calls[0][0];
    expect(payload).toEqual({ name: "Renamed Run", color: "#2563eb" });
    expect(Object.keys(payload).sort()).toEqual(["color", "name"]);
    expect("brandId" in payload).toBe(false);
    expect("userId" in payload).toBe(false);
    expect("id" in payload).toBe(false);
  });

  it("a color-only edit (name unchanged) still PATCHes { name, color } and advances", async () => {
    const onSave = vi.fn(async () => null);
    const onNext = vi.fn();
    render(
      <JoinStepBasics
        campaign={seededCampaign({ name: "Solo Run", color: "#2563eb" })}
        onSave={onSave}
        onNext={onNext}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: /use color #10b981/i }));
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({ name: "Solo Run", color: "#10b981" });
  });

  it("surfaces a save error inline and does NOT advance", async () => {
    const onSave = vi.fn(async () => "Name already taken");
    const onNext = vi.fn();
    render(
      <JoinStepBasics
        campaign={seededCampaign({ name: "Solo Run", color: "#2563eb" })}
        onSave={onSave}
        onNext={onNext}
      />,
    );

    const nameInput = screen.getByLabelText(/UGC deal name/i);
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "Conflict Name");
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/already taken/i),
    );
    expect(onNext).not.toHaveBeenCalled();
  });

  it("a malicious/attacker-controlled seed name is trimmed and sent verbatim — no silent mutation, no extra keys", async () => {
    // Realistic threat model: the seed GET is attacker-influenced (e.g. a
    // compromised brand admin set the master name to a script-injection
    // payload before the creator joined). React escapes render output, and
    // this step never HTML-interprets the value — it's plain text through a
    // controlled input — but the PATCH payload shape must stay exactly
    // { name, color } regardless of what the string contains.
    const maliciousName = "<script>alert(1)</script>";
    const onSave = vi.fn<SaveFn>(async () => null);
    const onNext = vi.fn();
    render(
      <JoinStepBasics
        campaign={seededCampaign({ name: maliciousName, color: "#2563eb" })}
        onSave={onSave}
        onNext={onNext}
      />,
    );

    const nameInput = screen.getByLabelText(/UGC deal name/i) as HTMLInputElement;
    expect(nameInput.value).toBe(maliciousName); // prefilled verbatim, unescaped-as-text
    await userEvent.type(nameInput, "!");
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1));
    const payload = onSave.mock.calls[0][0];
    expect(payload).toEqual({ name: `${maliciousName}!`, color: "#2563eb" });
    expect(Object.keys(payload).sort()).toEqual(["color", "name"]);
  });
});
