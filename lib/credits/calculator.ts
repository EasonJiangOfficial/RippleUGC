import { CREDIT_RATE_VERSION, priceCredits } from "./rates";

// SNAPCHAT is Boosted-only (0.5 credits like every platform, owner 2026-10-19).
export const CALCULATOR_PLATFORMS = ["TIKTOK", "INSTAGRAM", "YOUTUBE", "FACEBOOK", "SNAPCHAT"] as const;
export type CalculatorPlatform = typeof CALCULATOR_PLATFORMS[number];
export type CalculatorMode = "NATIVE" | "BOOSTED";
export type CalculatorInput = {
  videosPerDay: string | number;
  daysPerMonth: string | number;
  editedVideos: string | number;
  extraBoostedDeals: string | number;
  mode: CalculatorMode;
  platforms: readonly string[];
};
export type CalculatorField = keyof CalculatorInput;

function integer(value: string | number): number {
  if (typeof value === "string" && !/^\d+$/.test(value.trim())) return NaN;
  const result = Number(value);
  return Number.isSafeInteger(result) && result >= 0 ? result : NaN;
}

/** Read-only projection of today's ledger rates, never a charge or quota grant. */
export function calculateCreditUsage(input: CalculatorInput) {
  const errors: Partial<Record<CalculatorField, string>> = {};
  const videosPerDay = integer(input.videosPerDay);
  const daysPerMonth = integer(input.daysPerMonth);
  const editedVideos = integer(input.editedVideos);
  const extraBoostedDeals = integer(input.extraBoostedDeals);
  if (!Number.isFinite(videosPerDay)) errors.videosPerDay = "Enter a whole number of videos, zero or more.";
  if (!Number.isFinite(daysPerMonth) || daysPerMonth < 1 || daysPerMonth > 31) errors.daysPerMonth = "Enter a whole number of days from 1 to 31.";
  const monthlyVideos = videosPerDay * daysPerMonth;
  if (Number.isFinite(videosPerDay) && Number.isFinite(daysPerMonth) && !Number.isSafeInteger(monthlyVideos * CALCULATOR_PLATFORMS.length * 2)) errors.videosPerDay = "This volume is too large to calculate precisely. Enter fewer videos.";
  if (!Number.isFinite(editedVideos) || editedVideos > monthlyVideos) errors.editedVideos = "Enter a whole number from zero to your monthly video count.";
  if (!Number.isFinite(extraBoostedDeals) || !Number.isSafeInteger(extraBoostedDeals * priceCredits("BOOSTED_CAMPAIGN") * 2)) errors.extraBoostedDeals = "Enter a valid whole number of extra deals, zero or more.";
  if (input.mode !== "NATIVE" && input.mode !== "BOOSTED") errors.mode = "Choose a posting mode.";
  const platforms = new Set(input.platforms);
  if (!platforms.size || [...platforms].some(p => !(CALCULATOR_PLATFORMS as readonly string[]).includes(p))) errors.platforms = "Choose at least one supported platform.";
  if (input.mode === "BOOSTED" && platforms.has("FACEBOOK") && !platforms.has("INSTAGRAM")) errors.platforms = "Boosted Facebook crossposting requires Instagram. Select Instagram too.";
  if (input.mode === "NATIVE" && platforms.has("SNAPCHAT")) errors.platforms = "Snapchat posts only through Boosted posting. Clear Snapchat, or choose Boosted.";
  if (Object.keys(errors).length) return { ok: false as const, errors };

  const billableDestinations = input.mode === "BOOSTED" ? platforms.size : 0;
  const postingUnits = monthlyVideos * billableDestinations;
  const postingCredits = postingUnits ? priceCredits("PREMIUM_POST", postingUnits) : 0;
  const editingCredits = editedVideos ? priceCredits("EDIT", editedVideos) : 0;
  const dealCredits = extraBoostedDeals ? priceCredits("BOOSTED_CAMPAIGN", extraBoostedDeals) : 0;
  const totalCredits = postingCredits + editingCredits + dealCredits;
  if (!Number.isSafeInteger(totalCredits * 2)) return { ok: false as const, errors: { extraBoostedDeals: "This total is too large. Enter fewer extra deals." } };
  return { ok: true as const, monthlyVideos, editedVideos, destinationPosts: monthlyVideos * platforms.size, billableDestinations, postingCredits, editingCredits, dealCredits, totalCredits, rateVersion: CREDIT_RATE_VERSION };
}

export type BrandAssumptions = Record<"creatorCount" | "minPerDay" | "selectedPerDay" | "maxPerDay" | "daysPerMonth" | "editingPercent" | "postingCost" | "creatorSetCost" | "editingCost" | "marginPercent" | "postingPrice" | "creatorSetPrice" | "editingPrice", string | number>;

/** Currency and margin accept at most two decimal places, without exponent notation. */
function hundredths(value: string | number): number {
  const text = String(value).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return NaN;
  const [whole, fraction = ""] = text.split(".");
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(result) ? result : NaN;
}

/** Planning assumptions only: no provider invoice, live plan price, or billing mutation. */
export function calculateBrandQuote(input: CalculatorInput, assumptions: BrandAssumptions) {
  const errors: Partial<Record<keyof BrandAssumptions | "volume", string>> = {};
  // Brand volume is independent; only mode and destinations are shared with personal planning.
  const usage = calculateCreditUsage({ ...input, videosPerDay: 0, daysPerMonth: 1, editedVideos: 0, extraBoostedDeals: 0 });
  if (!usage.ok) errors.volume = "Check the posting mode and platform selections above first.";
  if (input.mode !== "BOOSTED") errors.volume = "Direct cost estimates are available for Boosted only. Normal posting costs are unknown here.";
  const creators = integer(assumptions.creatorCount);
  if (!Number.isFinite(creators) || creators < 1) errors.creatorCount = "Enter a whole number of creators, one or more.";
  const minimum = integer(assumptions.minPerDay);
  const selected = integer(assumptions.selectedPerDay);
  const maximum = integer(assumptions.maxPerDay);
  const days = integer(assumptions.daysPerMonth);
  for (const [key, value] of [["minPerDay", minimum], ["selectedPerDay", selected], ["maxPerDay", maximum]] as const) {
    if (!Number.isFinite(value)) errors[key] = "Enter a whole number of videos, zero or more.";
  }
  if (minimum > maximum) errors.maxPerDay = "Maximum must be at least the minimum.";
  if (selected < minimum || selected > maximum) errors.selectedPerDay = "Selected volume must fall between the minimum and maximum.";
  if (!Number.isFinite(days) || days < 1 || days > 31) errors.daysPerMonth = "Enter a whole number of days from 1 to 31.";
  const editedPercent = hundredths(assumptions.editingPercent);
  if (!Number.isFinite(editedPercent) || editedPercent > 10000) errors.editingPercent = "Enter an editing percentage from 0 to 100, with up to two decimal places.";
  const posting = hundredths(assumptions.postingCost);
  const creatorSet = hundredths(assumptions.creatorSetCost);
  const editing = hundredths(assumptions.editingCost);
  const postingPrice = hundredths(assumptions.postingPrice);
  const creatorSetPrice = hundredths(assumptions.creatorSetPrice);
  const editingPrice = hundredths(assumptions.editingPrice);
  const margin = hundredths(assumptions.marginPercent);
  for (const [key, value] of [["postingCost", posting], ["creatorSetCost", creatorSet], ["editingCost", editing], ["postingPrice", postingPrice], ["creatorSetPrice", creatorSetPrice], ["editingPrice", editingPrice]] as const) {
    if (!Number.isFinite(value)) errors[key] = "Enter a nonnegative USD amount with up to two decimal places.";
  }
  if (!Number.isFinite(margin) || margin >= 10000) errors.marginPercent = "Enter a percentage from 0 to below 100, with up to two decimal places.";
  if (!usage.ok || Object.keys(errors).length) return { ok: false as const, errors };

  const denominator = BigInt(10000 - margin);
  const quoteCents = (cost: bigint) => (cost * BigInt(10000) + denominator - BigInt(1)) / denominator;
  const suggested = [quoteCents(BigInt(posting) * BigInt(usage.billableDestinations)), quoteCents(BigInt(creatorSet)), quoteCents(BigInt(editing))];
  const safe = (value: bigint) => value <= BigInt(Number.MAX_SAFE_INTEGER);
  const scenarios = ([ ["Minimum", minimum], ["Selected", selected], ["Maximum", maximum] ] as const).map(([label, daily]) => {
    const videos = BigInt(daily) * BigInt(days);
    const edited = (videos * BigInt(editedPercent) + BigInt(9999)) / BigInt(10000);
    const deliveries = videos * BigInt(usage.billableDestinations);
    const cost = deliveries * BigInt(posting) + edited * BigInt(editing) + BigInt(creatorSet);
    const quote = videos * BigInt(postingPrice) + edited * BigInt(editingPrice) + BigInt(creatorSetPrice);
    const teamVideos = videos * BigInt(creators);
    const teamEdited = edited * BigInt(creators);
    const teamDeliveries = deliveries * BigInt(creators);
    const teamCost = cost * BigInt(creators);
    const teamQuote = quote * BigInt(creators);
    if (![teamVideos, teamEdited, teamDeliveries, teamCost, teamQuote].every(safe)) return null;
    const postingCredits = Number(teamDeliveries) ? priceCredits("PREMIUM_POST", Number(teamDeliveries)) : 0;
    const editingCredits = Number(teamEdited) ? priceCredits("EDIT", Number(teamEdited)) : 0;
    const teamCredits = postingCredits + editingCredits;
    if (!Number.isSafeInteger(teamCredits * 2)) return null;
    return { label, videosPerCreator: Number(videos), teamVideos: Number(teamVideos), teamEditedVideos: Number(teamEdited), teamDestinationPosts: Number(teamDeliveries), teamCredits, perCreatorCost: Number(cost) / 100, perCreatorQuote: Number(quote) / 100, teamCost: Number(teamCost) / 100, teamQuote: Number(teamQuote) / 100, contribution: Number(teamQuote - teamCost) / 100, contributionPercent: teamQuote === BigInt(0) ? null : Number(teamQuote - teamCost) / Number(teamQuote) * 100 };
  });
  if (scenarios.some(value => value === null) || !suggested.every(safe)) {
    return { ok: false as const, errors: { creatorCount: "This estimate is too large to calculate precisely. Reduce the volume or costs." } };
  }
  return { ok: true as const, scenarios: scenarios.filter(value => value !== null), suggestedPostingPrice: Number(suggested[0]) / 100, suggestedCreatorSetPrice: Number(suggested[1]) / 100, suggestedEditingPrice: Number(suggested[2]) / 100 };
}
