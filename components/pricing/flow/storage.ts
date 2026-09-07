/**
 * WHERE THE TYPEFORM'S ANSWERS LIVE — `localStorage`, and nowhere else.
 *
 * ═══ THIS WAS AN OWNER DECISION, NOT AN OVERSIGHT ══════════════════════════
 * The plan for this feature recommended a `CreatorEarningsProfile` Prisma
 * model so a visitor who answered on a laptop and signed up on a phone would
 * still have their answers. The owner declined it, verbatim: *"If you haven't
 * implemented the system, I want to store it locally, like the answers, and
 * then the answer is stored locally. Also if the user has filled it out, that
 * should be on local storage."*
 *
 * ⚠️ SO THE COST IS ACCEPTED AND STATED, so nobody "fixes" it later:
 * `localStorage` is per-browser, per-profile and per-device. A creator who
 * fills the form on a laptop and signs up on their phone WILL be asked again,
 * and clearing site data loses their answers. That is the agreed price of not
 * storing this server-side.
 *
 * ⛔ DO NOT ADD A SERVER FALLBACK. A `CreatorEarningsProfile` model, an
 * `/api/creator/earnings-profile` route, or a column on `User` all reintroduce
 * exactly the thing that was declined. If the tradeoff ever needs revisiting,
 * that is an owner call and not a refactor.
 *
 * ═══ ONE KEY, ONE SHAPE, ONE READER ════════════════════════════════════════
 * The landing typeform and `/pricing/decide` write and read THE SAME THING.
 * That is the whole mechanism behind the owner's rule: *"this decide screen
 * should now lead with the type form. The only exception to this is if, in
 * local storage, it's marked as if a creator has already filled it out on the
 * landing page or somewhere else."* One check, not a hierarchy:
 *
 *     answers present  →  show the loaded result and the price cards
 *     no answers       →  run the form
 *
 * The key name follows the existing precedent in this codebase,
 * `ripple.editor.locale`.
 *
 * ═══ TWO WAYS THIS CAN HURT SOMEBODY, AND THE GUARDS FOR BOTH ══════════════
 * 1. **`localStorage` THROWS.** Not "returns null" — throws outright, on
 *    property access, in a private window, with site data blocked, and during
 *    thumbnail capture. Every read and write below is in a `try`/`catch` and
 *    every failure resolves to "no answers", i.e. RUN THE FORM. It never
 *    resolves to a blank screen and never to a half-loaded projection.
 * 2. **THE VALUE IS USER-WRITABLE TEXT.** Anyone can hand-edit it, and a
 *    half-written value survives a crashed tab. It is validated field by field
 *    BEFORE anything money-shaped is computed from it; a bad shape resolves to
 *    "no answers" and re-runs the form rather than putting `$NaN` on screen.
 *    ⚠️ `INPUT_LIMITS` clamping is arithmetic protection and is NOT schema
 *    validation. Using it as such turns `{videosPerDay: "banana"}` into a
 *    confident `1` instead of a fresh start.
 *
 * ═══ WHAT IS DELIBERATELY NOT STORED ═══════════════════════════════════════
 * The in-progress step. Only a COMPLETED answer set is written, so a refresh
 * halfway through the questions starts the questions again. One key holding
 * one finished statement is the whole contract; a second key tracking a
 * cursor would be a second shape for the one reader to disagree with.
 */
import {
  VIDEO_LEGS,
  type EarningsFlowInput,
  type VideoLeg,
} from "@/lib/landing/earnings-flow";
import { parseNeeds, type PlanNeeds } from "./recommend";

/** The one key. Precedent: `ripple.editor.locale`. */
export const ANSWERS_KEY = "ripple.earnings.answers";

/**
 * ⚠️ VERSION 2 — the recommender's four questions joined the form (2026-09-03).
 *
 * A `v: 1` payload is DISCARDED, not migrated, and that is the whole
 * "the form is complete" contract other surfaces depend on: a stored set that
 * predates the plan questions has no answer for them, so it is not a completed
 * run and {@link readAnswers} must say so. Migrating it with zeroes would
 * invent an answer the visitor never gave and then recommend a plan from it.
 * The cost is one re-run of the form, once.
 */
export interface SavedAnswers {
  /** Schema version. A value that is not `2` is discarded, never migrated. */
  v: 2;
  answers: EarningsFlowInput;
  /** What they want Ripple to do for them in a month. Drives the plan pick. */
  needs: PlanNeeds;
  /** ISO 8601 — the moment the visitor last stated these numbers. */
  answeredAt: string;
}

/**
 * Answers age. Somebody who answered six months ago charges different rates
 * now, and showing that as current is the dishonest failure this whole feature
 * keeps guarding against.
 *
 * 90 days is a judgement — nothing in the code implies it. Under it, the
 * result is shown with a quiet "update them" link. Over it, the page leads
 * with the form PRE-FILLED from the stale answers and asks the visitor to
 * confirm. That is a re-consent, not a re-interrogation.
 *
 * ⛔ An old projection is never presented as current with today's date on it.
 */
export const STALE_AFTER_DAYS = 90;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Shape check for one answer set, field by field. Returns a NEW object built
 * from validated fields only, so nothing extra survives out of a parsed
 * payload into the arithmetic.
 */
export function parseAnswers(raw: unknown): EarningsFlowInput | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (!isFiniteNumber(o.videosPerDay) || !isFiniteNumber(o.basePayPerVideo)) {
    return null;
  }
  const legs = o.minutesPerLeg;
  if (!legs || typeof legs !== "object") return null;
  const minutesPerLeg = {} as Record<VideoLeg, number>;
  for (const leg of VIDEO_LEGS) {
    const value = (legs as Record<string, unknown>)[leg];
    // A RENAMED OR MISSING LEG IS CORRUPTION, not a default. Discard.
    if (!isFiniteNumber(value)) return null;
    minutesPerLeg[leg] = value;
  }
  return {
    videosPerDay: o.videosPerDay,
    basePayPerVideo: o.basePayPerVideo,
    minutesPerLeg,
  };
}

/**
 * ⛳ THE ONE PREDICATE: the stored answers, or `null` for "run the form".
 *
 * ⚠️ OTHER SURFACES GATE ON THIS. `/pricing/decide` and the landing page both
 * ask exactly this question — "has this visitor completed the form?" — and a
 * non-null return is the ONLY answer to it. Its name and its contract are
 * fixed: **non-null means EVERY question has an answer, the earnings three and
 * the plan four.** A payload missing either half comes back `null`.
 *
 * ⛔ Do not add a second, looser predicate beside it. Two ways to ask "is it
 * complete?" is exactly how one surface shows plan cards to somebody the other
 * is still questioning.
 *
 * `null` covers every failure identically and on purpose: no key, blocked
 * storage, unparseable JSON, wrong version, bad shape, missing half. There is
 * exactly one fallback behaviour and it is the safe one.
 */
export function readAnswers(): SavedAnswers | null {
  let raw: string | null = null;
  try {
    // ⚠️ The property access itself throws in some contexts, so it is INSIDE
    // the try — `typeof window` alone is not the guard people think it is.
    raw = window.localStorage.getItem(ANSWERS_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const o = parsed as Record<string, unknown>;
  if (o.v !== 2) return null;
  if (typeof o.answeredAt !== "string" || Number.isNaN(Date.parse(o.answeredAt))) {
    return null;
  }
  const answers = parseAnswers(o.answers);
  if (!answers) return null;
  const needs = parseNeeds(o.needs);
  if (!needs) return null;
  return { v: 2, answers, needs, answeredAt: o.answeredAt };
}

/**
 * Write a COMPLETED answer set, stamped now. Silent on failure by design.
 *
 * ⚠️ `needs` IS REQUIRED, not optional. An optional argument here would let a
 * caller write a half-form that {@link readAnswers} then rejects, which reads
 * to the visitor as "it forgot my answers" rather than as the bug it is.
 */
export function writeAnswers(
  answers: EarningsFlowInput,
  needs: PlanNeeds,
  answeredAt: string = new Date().toISOString(),
): void {
  try {
    window.localStorage.setItem(
      ANSWERS_KEY,
      JSON.stringify({ v: 2, answers, needs, answeredAt } satisfies SavedAnswers),
    );
  } catch {
    // Quota, a blocked store, a private window. The flow still works; the
    // visitor is simply asked again next time, which is the documented cost.
  }
}

/** Start over. Removes the key so the next read is honestly "no answers". */
export function clearAnswers(): void {
  try {
    window.localStorage.removeItem(ANSWERS_KEY);
  } catch {
    /* see writeAnswers */
  }
}

/** Older than {@link STALE_AFTER_DAYS} — the re-consent branch. */
export function isStale(answeredAt: string, now: number = Date.now()): boolean {
  const at = Date.parse(answeredAt);
  // An unparseable date cannot be shown as "from 12 Mar", so treat it as stale
  // and ask again rather than printing an invalid date beside real money.
  if (Number.isNaN(at)) return true;
  return now - at > STALE_AFTER_DAYS * 24 * 60 * 60 * 1000;
}

/* ══════════════════════════════════════════════════════════════════════════
   THE BILLING INTERVAL — A SECOND KEY, AND WHY IT IS NOT PART OF THE ONE ABOVE
   ══════════════════════════════════════════════════════════════════════════
   Owner, 2026-09-04: *"Also I don't see the yearly toggle to get to the yearly
   prices."* The cards' step carries a Monthly / Yearly toggle again, and a
   toggle that forgets which way it was pointing every time the visitor steps
   Back is a control that argues with them.

   ⛔ IT IS DELIBERATELY NOT A FIELD ON `SavedAnswers`. That payload is the
   COMPLETION CONTRACT — `readAnswers()` returning non-null is how two surfaces
   decide the form is finished — and a corrupt or absent display preference must
   never be able to make a finished form read as unfinished. Different lifetime,
   different failure mode, different key.

   ⚠️ AND IT IS NOT A SECOND ANSWER. Nothing is computed from it: it selects
   which of two prices `PRICING` already carries is printed. A bad value falls
   back to MONTHLY, which is the owner's default.
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * The two ways this product bills.
 *
 * ⛳ RE-EXPORTED, NOT RESTATED (2026-09-04). It was spelled out here AND in
 * `app/pricing/page.tsx` as a local `Interval`, and the day the landing
 * toggle started travelling in the URL a third copy would have appeared in
 * `app/register/page.tsx`. lib/pricing/interval.ts owns the union and the
 * parser that validates a URL param against it.
 */
export type { BillingInterval } from "@/lib/pricing/interval";
import type { BillingInterval } from "@/lib/pricing/interval";

/** Precedent: `ripple.earnings.answers`, `ripple.editor.locale`. */
export const INTERVAL_KEY = "ripple.pricing.interval";

/**
 * The remembered interval, or MONTHLY.
 *
 * ⚠️ MONTHLY IS THE DEFAULT AND IT IS A DECISION. `/pricing` opens on yearly;
 * this surface opens on monthly because the card's big number is the monthly
 * price and the reveal has just quoted a monthly earnings figure beside it.
 * Two monthly figures compare; a yearly-effective price against a monthly
 * income does not.
 */
export function readInterval(): BillingInterval {
  try {
    return window.localStorage.getItem(INTERVAL_KEY) === "yearly"
      ? "yearly"
      : "monthly";
  } catch {
    // Blocked storage, a private window. Monthly, exactly as on a first visit.
    return "monthly";
  }
}

/** Remember it. Silent on failure, like {@link writeAnswers}. */
export function writeInterval(interval: BillingInterval): void {
  try {
    window.localStorage.setItem(INTERVAL_KEY, interval);
  } catch {
    /* see writeAnswers */
  }
}
