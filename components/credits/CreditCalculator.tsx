"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Input } from "@/components/shadcn/input";
import { Label } from "@/components/shadcn/label";
import { Checkbox } from "@/components/shadcn/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/shadcn/radio-group";
import { calculateCreditUsage, calculateBrandQuote, CALCULATOR_PLATFORMS, type BrandAssumptions, type CalculatorField, type CalculatorMode, type CalculatorPlatform } from "@/lib/credits/calculator";
import { priceCredits } from "@/lib/credits/rates";
import type { CreditCalculatorEconomicsPayload } from "@/lib/admin/credit-plan-economics-contract";

const names: Record<CalculatorPlatform, string> = { TIKTOK: "TikTok", INSTAGRAM: "Instagram", YOUTUBE: "YouTube", FACEBOOK: "Facebook", SNAPCHAT: "Snapchat" };
const number = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 1 });
const dollars = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD" });
const cents = (value: number) => dollars(value / 100);

export function CreditCalculator({
  embedded = false,
  initialEconomics = null,
}: {
  embedded?: boolean;
  initialEconomics?: CreditCalculatorEconomicsPayload | null;
}) {
  const [videosPerDay, setVideosPerDay] = useState("1");
  const [daysPerMonth, setDaysPerMonth] = useState("30");
  const [editedVideos, setEditedVideos] = useState("0");
  const [extraBoostedDeals, setExtraBoostedDeals] = useState("0");
  const [mode, setMode] = useState<CalculatorMode>("BOOSTED");
  const [platforms, setPlatforms] = useState<CalculatorPlatform[]>(CALCULATOR_PLATFORMS.filter(p => p !== "SNAPCHAT"));
  const [economics, setEconomics] = useState<CreditCalculatorEconomicsPayload | null>(initialEconomics);
  const [economicsError, setEconomicsError] = useState(false);
  const [assumptions, setAssumptions] = useState<BrandAssumptions>(() => ({ creatorCount: "1", minPerDay: "1", selectedPerDay: "2", maxPerDay: "4", daysPerMonth: "30", editingPercent: "0", postingCost: initialEconomics ? String(initialEconomics.directCosts.premiumPostDestinationCents / 100) : "", creatorSetCost: initialEconomics ? String(initialEconomics.directCosts.boostedAccountSetMonthCents / 100) : "", editingCost: initialEconomics ? (initialEconomics.directCosts.editCents / 100).toFixed(2) : "", marginPercent: "50", postingPrice: "1.60", creatorSetPrice: "50", editingPrice: "7" }));
  useEffect(() => {
    if (economics) return;
    let cancelled = false;
    void fetch("/api/admin/credit-calculator", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Unable to load plan economics");
        return response.json() as Promise<CreditCalculatorEconomicsPayload>;
      })
      .then((payload) => {
        if (cancelled) return;
        setEconomics(payload);
        setAssumptions((current) => ({
          ...current,
          postingCost: String(payload.directCosts.premiumPostDestinationCents / 100),
          creatorSetCost: String(payload.directCosts.boostedAccountSetMonthCents / 100),
          editingCost: (payload.directCosts.editCents / 100).toFixed(2),
        }));
      })
      .catch(() => {
        if (!cancelled) setEconomicsError(true);
      });
    return () => { cancelled = true; };
  }, [economics]);
  const input = { videosPerDay, daysPerMonth, editedVideos, extraBoostedDeals, mode, platforms };
  const result = calculateCreditUsage(input);
  const brand = calculateBrandQuote(input, assumptions);
  const planDestinationValidation = calculateCreditUsage({
    videosPerDay: "0",
    daysPerMonth: "1",
    editedVideos: "0",
    extraBoostedDeals: "0",
    mode: "BOOSTED",
    platforms,
  });
  const planEconomics = planDestinationValidation.ok && economics
    ? economics.planEconomicsByDestination[String(platforms.length) as "1" | "2" | "3" | "4"]
    : null;
  const errors = result.ok ? {} : result.errors;
  function field(id: CalculatorField, label: string, value: string, set: (value: string) => void, min = 0, max?: number) {
    const error = errors[id];
    return <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type="number" inputMode="numeric" min={min} max={max} step={1} value={value} onChange={event => set(event.target.value)} aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined} className="h-11 sm:h-9" />
      {error && <p id={`${id}-error`} className="text-xs text-[var(--color-danger)]">{error}</p>}
    </div>;
  }
  return <div className={embedded ? "space-y-5" : "mx-auto max-w-4xl space-y-5 px-4 py-6"}>
    <header className="space-y-2">
      {!embedded && <Link href="/admin" className="inline-flex min-h-11 items-center gap-1.5 text-control text-themed-muted hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to Admin
      </Link>}
      <h1 className="text-heading-2 text-themed">Credit calculator</h1>
      <p className="text-body-sm text-themed-muted">Plan a month of videos. See the credits for posting, editing, and any extra Boosted deals.</p>
    </header>

    <Card className="space-y-4 p-4" aria-labelledby="plan-economics-heading">
      <div className="space-y-1">
        <h2 id="plan-economics-heading" className="text-heading-3 text-themed">Plan economics</h2>
        <p className="text-body-sm text-themed-muted">
          Capacity uses the {platforms.length || 0} selected platform destination{platforms.length === 1 ? "" : "s"}. Phone posting includes warm-up and posting; editing is charged once per video.
        </p>
      </div>
      <p className="rounded-lg border border-themed bg-[var(--surface-secondary)] p-3 text-xs text-themed-muted">
        {economics ? <>Canonical direct costs: {cents(economics.directCosts.premiumPostDestinationCents)} per phone-posted destination, {cents(economics.directCosts.boostedAccountSetMonthCents)} per Boosted account set each month, and {cents(economics.directCosts.editCents)} per edit.</> : economicsError ? "Plan economics could not be loaded. Try again." : "Loading protected plan economics…"}
      </p>
      {planEconomics ? (
        <div className="grid gap-3 lg:grid-cols-3" data-testid="plan-economics">
          {planEconomics.map((plan) => (
            <section key={plan.tier} className="space-y-3 rounded-lg border border-themed p-4" aria-label={`${plan.tier} plan economics`}>
              <div>
                <h3 className="text-sm font-medium text-themed">{plan.tier === "LITE" ? "Lite" : plan.tier === "PRO" ? "Pro" : "Max"}</h3>
                <p className="text-2xl font-medium tabular-nums text-themed">{dollars(plan.monthlyListPrice)}<span className="text-xs font-normal text-themed-muted"> / month list</span></p>
              </div>
              <dl className="space-y-2 text-sm">
                <div><dt className="text-themed-muted">Included Boosted account sets / deals</dt><dd>{plan.includedBoostedDeals}</dd></div>
                <div><dt className="text-themed-muted">Included monthly credits</dt><dd>{plan.includedMonthlyCredits === null ? "Not credit-metered" : plan.includedMonthlyCredits}</dd></div>
                <div><dt className="text-themed-muted">Phone warm-up + posting only</dt><dd>{plan.phonePostedVideos} videos / month</dd></div>
                <div><dt className="text-themed-muted">Phone warm-up + posting + editing</dt><dd>{plan.phonePostedEditedVideos} videos / month</dd></div>
                <div><dt className="text-themed-muted">Modeled direct cost, all credits used</dt><dd>{cents(plan.directCostMinCents)}–{cents(plan.directCostMaxCents)}</dd></div>
                <div><dt className="text-themed-muted">Contribution / margin range</dt><dd>{cents(plan.contributionMinCents)}–{cents(plan.contributionMaxCents)} · {number(plan.contributionMarginMinPercent)}%–{number(plan.contributionMarginMaxPercent)}%</dd></div>
              </dl>
              {plan.tier === "LITE" && (
                <p className="text-xs text-themed-muted">
                  Lite includes 0 phone-posted videos. The creator handles manual warm-up (10 min/platform/day × 4 platforms). Normal non-phone posting remains available.
                </p>
              )}
            </section>
          ))}
        </div>
      ) : (
        <p role="status" className="text-sm text-themed-muted">{!economics && !economicsError ? "Loading protected plan economics…" : economicsError ? "Plan economics could not be loaded. Try again." : "Choose a valid Boosted destination set to calculate plan capacity."}</p>
      )}
      <p className="text-xs text-themed-muted">
        Contribution is monthly list price minus the modeled direct-cost range, before payment fees, infrastructure, support, and other overhead; it is not net profit. The range assumes every included credit is used entirely on phone posting at the low end or entirely on editing at the high end, and all included Boosted account sets are active all month. Lite’s modeled range excludes the provider cost of normal non-phone posting. Brand-team assumptions below are editable planning inputs.
      </p>
    </Card>

    <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)]">
      <Card className="space-y-5 p-4">
        <section aria-labelledby="volume-heading" className="space-y-3">
          <h2 id="volume-heading" className="text-sm font-medium">Your videos</h2>
          <div className="grid grid-cols-2 gap-3">
            {field("videosPerDay", "Videos per day", videosPerDay, setVideosPerDay)}
            {field("daysPerMonth", "Days per month", daysPerMonth, setDaysPerMonth, 1, 31)}
          </div>
          {field("editedVideos", "Videos needing editing this month", editedVideos, setEditedVideos, 0, Number(videosPerDay) * Number(daysPerMonth) || 0)}
          <p className="text-xs text-themed-muted">One edit costs {number(priceCredits("EDIT"))} credits, no matter how many platforms receive the video.</p>
        </section>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Posting mode</legend>
          <RadioGroup value={mode} onValueChange={value => setMode(value as CalculatorMode)} className="grid grid-cols-2 gap-3">
            {(["BOOSTED", "NATIVE"] as const).map(value => <div key={value} className="flex min-h-11 items-center gap-2">
              <RadioGroupItem id={`mode-${value}`} value={value} />
              <Label htmlFor={`mode-${value}`} className="flex min-h-11 items-center">{value === "BOOSTED" ? "Boosted" : "Normal (API)"}</Label>
            </div>)}
          </RadioGroup>
          <p className="text-xs text-themed-muted">{mode === "BOOSTED" ? `Boosted posting costs ${number(priceCredits("PREMIUM_POST"))} credits per platform destination.` : "Normal posting costs no credits. Your plan's daily posting limit still applies."}</p>
        </fieldset>

        <fieldset aria-describedby="platform-note" className="space-y-2">
          <legend className="text-sm font-medium">Post each video to</legend>
          <div className="grid grid-cols-2 gap-x-3">
            {CALCULATOR_PLATFORMS.map(platform => <div key={platform} className="flex min-h-11 items-center gap-2">
              <Checkbox id={`platform-${platform}`} checked={platforms.includes(platform)} onCheckedChange={checked => setPlatforms(current => checked === true ? [...current, platform] : current.filter(value => value !== platform))} aria-invalid={!!errors.platforms} />
              <Label htmlFor={`platform-${platform}`} className="flex min-h-11 items-center">{names[platform]}</Label>
            </div>)}
          </div>
          <p id="platform-note" className="text-xs text-themed-muted">{mode === "BOOSTED" ? `Facebook crossposts through Instagram and costs ${number(priceCredits("PREMIUM_POST"))} posting credits per video. Instagram must be selected and Facebook linked for delivery.` : "Facebook is an independent destination in normal mode."}</p>
          {errors.platforms && <p role="alert" className="text-xs text-[var(--color-danger)]">{errors.platforms}</p>}
        </fieldset>

        <section className="space-y-2 border-t border-themed pt-4" aria-label="Extra Boosted deals">
          {field("extraBoostedDeals", "Extra Boosted deals per month", extraBoostedDeals, setExtraBoostedDeals)}
          <p className="text-xs text-themed-muted">Optional: {number(priceCredits("BOOSTED_CAMPAIGN"))} credits per extra deal each month. Enter only deals beyond those included in your plan. Included deals are not charged here.</p>
        </section>
      </Card>

      <Card className="space-y-4 p-4" aria-labelledby="estimate-heading">
        <h2 id="estimate-heading" className="text-sm font-medium">Monthly estimate</h2>
        <div aria-live="polite" aria-atomic="true">
          {result.ok ? <>
            <p className="text-3xl font-medium tabular-nums text-themed" data-testid="calculator-total">{number(result.totalCredits)} <span className="text-sm text-themed-muted">credits / month</span></p>
            <p className="mt-2 text-sm text-themed-muted">{number(result.monthlyVideos)} videos · {number(result.destinationPosts)} platform posts</p>
            <dl className="mt-4 space-y-3 border-t border-themed pt-4 text-sm">
              <div className="flex justify-between gap-3"><dt>Posting</dt><dd className="tabular-nums">{number(result.postingCredits)} credits</dd></div>
              <div className="flex justify-between gap-3"><dt>Editing ({number(result.editedVideos)} videos)</dt><dd className="tabular-nums">{number(result.editingCredits)} credits</dd></div>
              <div className="flex justify-between gap-3"><dt>Extra Boosted deals</dt><dd className="tabular-nums">{number(result.dealCredits)} credits</dd></div>
            </dl>
            <p className="mt-4 text-xs text-themed-muted">{mode === "BOOSTED" ? `${result.billableDestinations} billable destinations per video. Facebook is a separate charged delivery, not a separate provider account.` : "No posting credits in normal mode. Editing and extra Boosted deals are separate."}</p>
          </> : <p role="status" className="text-sm text-themed-muted">Check the highlighted inputs to see your estimate.</p>}
        </div>
        <p className="border-t border-themed pt-3 text-xs text-themed-muted">This is an estimate, not a purchase or a schedule. It does not subtract your balance or included monthly credits. Account readiness and plan limits still apply.</p>
      </Card>
    </div>
    <Card className="space-y-4 p-4" aria-labelledby="brand-heading">
      <div className="space-y-2">
        <h2 id="brand-heading" className="text-sm font-medium">Brand team pricing</h2>
        <p className="text-body-sm text-themed-muted">One post means one video distributed to the platforms selected above. Set brand targets, then estimate where creators may land within the range. Targets are not enforced commitments, and selected volume is a planning estimate, not measured performance.</p>
        <p className="text-xs text-themed-muted">Brand volume is separate from your personal estimate. Each creator has the same daily range; team totals pool their videos. Credits below cover posting and editing only, not extra deals.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {([
          ["creatorCount", "Creators", "1"],
          ["daysPerMonth", "Brand days per month", "1"],
          ["minPerDay", "Minimum videos per creator per day", "1"],
          ["maxPerDay", "Maximum videos per creator per day", "1"],
          ["selectedPerDay", "Selected videos per creator per day", "1"],
          ["editingPercent", "Videos needing editing (%)", "0.01"],
        ] as const).map(([key, label, step]) => <div className="space-y-2" key={key}>
          <Label htmlFor={`brand-${key}`}>{label}</Label>
          <Input id={`brand-${key}`} type="number" inputMode={step === "1" ? "numeric" : "decimal"} min={key === "creatorCount" || key === "daysPerMonth" ? 1 : 0} max={key === "editingPercent" ? 100 : key === "daysPerMonth" ? 31 : undefined} step={step} value={assumptions[key]} onChange={event => setAssumptions(current => ({ ...current, [key]: event.target.value }))} aria-invalid={!brand.ok && !!brand.errors[key]} aria-describedby={!brand.ok && brand.errors[key] ? `brand-${key}-error` : undefined} className="h-11 sm:h-9" />
          {!brand.ok && brand.errors[key] && <p id={`brand-${key}-error`} className="text-xs text-[var(--color-danger)]">{brand.errors[key]}</p>}
        </div>)}
      </div>
      <p className="text-xs text-themed-muted">Editing percentage applies separately to each scenario, rounded up to a whole video per creator. Editing is priced once per video, not per destination.</p>
      <div className="space-y-3 border-t border-themed pt-4">
        <h3 className="text-sm font-medium">Proposed selling rates</h3>
        <p className="text-xs text-themed-muted">Editable proposal, not current tiers or live billing. The same per-video rate applies at every volume. The active-set fee is charged once per creator each month, including months with zero videos.</p>
        <div className="grid gap-3 sm:grid-cols-3">
          {([
            ["postingPrice", "Posting price per video (USD)"],
            ["editingPrice", "Price per edit (USD)"],
            ["creatorSetPrice", "Monthly active-set fee (USD)"],
          ] as const).map(([key, label]) => <div className="space-y-2" key={key}>
            <Label htmlFor={`brand-${key}`}>{label}</Label>
            <Input id={`brand-${key}`} type="number" inputMode="decimal" min={0} step="0.01" value={assumptions[key]} onChange={event => setAssumptions(current => ({ ...current, [key]: event.target.value }))} aria-invalid={!brand.ok && !!brand.errors[key]} aria-describedby={!brand.ok && brand.errors[key] ? `brand-${key}-error` : undefined} className="h-11 sm:h-9" />
            {!brand.ok && brand.errors[key] && <p id={`brand-${key}-error`} className="text-xs text-[var(--color-danger)]">{brand.errors[key]}</p>}
          </div>)}
        </div>
      </div>
      <details className="space-y-3 border-t border-themed pt-4">
        <summary className="cursor-pointer text-sm font-medium">Cost assumptions and suggested rates</summary>
        <p className="text-xs text-themed-muted">Boosted only. USD costs are editable assumptions, not verified invoices. Posting includes Facebook. One active creator-set per creator is assumed; the $25 monthly billing unit is unverified.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {([
            ["postingCost", "Cost per platform delivery (USD)"],
            ["creatorSetCost", "Monthly cost per active creator-set (USD)"],
            ["editingCost", "Cost per edited video (USD)"],
            ["marginPercent", "Target contribution margin (%)"],
          ] as const).map(([key, label]) => <div className="space-y-2" key={key}>
            <Label htmlFor={`brand-${key}`}>{label}</Label>
            <Input id={`brand-${key}`} type="number" inputMode="decimal" min={0} max={key === "marginPercent" ? 99.99 : undefined} step="0.01" value={assumptions[key]} onChange={event => setAssumptions(current => ({ ...current, [key]: event.target.value }))} aria-invalid={!brand.ok && !!brand.errors[key]} aria-describedby={!brand.ok && brand.errors[key] ? `brand-${key}-error` : undefined} className="h-11 sm:h-9" />
            {!brand.ok && brand.errors[key] && <p id={`brand-${key}-error`} className="text-xs text-[var(--color-danger)]">{brand.errors[key]}</p>}
          </div>)}
        </div>
        {brand.ok && <p className="text-xs text-themed-muted">Suggested rates at this target: {dollars(brand.suggestedPostingPrice)} per video for posting, {dollars(brand.suggestedEditingPrice)} per edit, {dollars(brand.suggestedCreatorSetPrice)} per active-set month. Each is cost ÷ (1 − margin), rounded up to cents. Suggestions do not change your selling rates.</p>}
      </details>
      <div className="border-t border-themed pt-4" aria-live="polite">
        {brand.ok ? <div className="grid gap-3 md:grid-cols-3" data-testid="brand-estimate">
          {brand.scenarios.map(scenario => <section key={scenario.label} className="space-y-3 rounded-lg border border-themed p-3" aria-label={`${scenario.label} monthly scenario`}>
            <h3 className="text-sm font-medium">{scenario.label} / month</h3>
            <p className="text-xs text-themed-muted">{number(scenario.videosPerCreator)} videos per creator</p>
            <dl className="space-y-2 text-sm">
              <div><dt className="text-themed-muted">Team videos / edited</dt><dd>{number(scenario.teamVideos)} / {number(scenario.teamEditedVideos)}</dd></div>
              <div><dt className="text-themed-muted">Platform deliveries</dt><dd>{number(scenario.teamDestinationPosts)}</dd></div>
              <div><dt className="text-themed-muted">Team credits</dt><dd>{number(scenario.teamCredits)}</dd></div>
              <div><dt className="text-themed-muted">Assumed team direct cost</dt><dd>{dollars(scenario.teamCost)}</dd></div>
              <div><dt className="text-themed-muted">Team quoted price</dt><dd className="font-medium">{dollars(scenario.teamQuote)}</dd></div>
              <div><dt className="text-themed-muted">Quoted price per creator</dt><dd>{dollars(scenario.perCreatorQuote)}</dd></div>
              <div><dt className="text-themed-muted">Team contribution</dt><dd>{dollars(scenario.contribution)} ({scenario.contributionPercent === null ? "margin unavailable at $0 revenue" : `${number(scenario.contributionPercent)}%`})</dd></div>
            </dl>
          </section>)}
        </div> : <p role="status" className="text-sm text-themed-muted">{brand.errors.volume || "Check the highlighted assumptions to see your team estimate."}</p>}
      </div>
      <p className="text-xs text-themed-muted">Quoted price = videos × posting price + edits × editing price + creators × monthly active-set fee. Contribution is quoted price minus assumed direct cost, before payment fees, infrastructure, support, and other overhead, not net profit. Actual volume would change the variable portion at the same unit rates. This page does not measure delivery, enforce targets, or generate invoices.</p>
    </Card>
  </div>;
}
