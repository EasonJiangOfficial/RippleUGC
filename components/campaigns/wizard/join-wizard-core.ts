/**
 * join-wizard-core — pure helpers for the "join an open campaign" wizard
 * (app/campaigns/join/page.tsx).
 *
 * Owner request: joining an OPEN campaign should route through a create-LIKE,
 * PREFILLED, EDITABLE wizard instead of the old one-click POST+toast. The join
 * itself is done at flow entry (link-or-create the creator's replica via
 * POST /api/campaigns/joinable/[id]/join); the wizard then seeds from that
 * replica and lets the joiner review/edit before committing.
 *
 * ADAPTIVE editability, keyed on the server-computed `brandSponsored` flag
 * (isBrandSponsoredCampaign: brandId set AND brand.orgType !== "COMMUNITY" — the
 * client can't read orgType off the preview, so the server decides it):
 *   - CASE A — brand-SPONSORED replica (brandSponsored true): hashtags / daily
 *     limit / pay are brand-controlled, shown READ-ONLY; only connect-accounts +
 *     the review/notes step are editable. (The PATCH /api/campaigns/[id] brand
 *     strip is the server-side backstop — this flow adds no bypass.)
 *   - CASE B — NOT sponsored (brandSponsored false): a standalone replica
 *     (brandId null, creator-owned) OR a COMMUNITY-org master (brandId set, but
 *     orgType COMMUNITY) — every step is editable + prefilled, exactly like the
 *     create wizard. The joiner owns their own hashtags / daily limit / pay.
 *
 * This module deliberately REUSES the create wizard's step registry
 * (CREATE_WIZARD_STEPS) and the shared WizardCampaign shape. The fulfilment
 * step (1) is always shown, for both cases (owner, 2026-08-14: "same with
 * the create your campaign flow" — the normal-vs-boosted choice leads here
 * too). BASICS_STEP (name & color, step 2) is handled differently per case
 * (fix round, queued owner item):
 *   - CASE A: brand-owned, server-stripped on PATCH — the wizard skips it
 *     entirely (isStepSkipped) and lands straight on hashtags, exactly as
 *     the create wizard's StepBasics-POST seam is replaced wholesale by the
 *     join seed.
 *   - CASE B: the creator's OWN name/color — the wizard INCLUDES this step,
 *     prefilled from the seeded replica, editable via the same PATCH contract
 *     as every other join-wizard leaf (JoinStepBasics, not StepBasics — this
 *     step already has a campaign row and PATCHes it; it never POSTs).
 * Everything here is client-safe and side-effect-free.
 */

import {
  parseWizardCampaign,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";
import {
  BASICS_STEP,
  CONNECT_ACCOUNTS_STEP,
  TOTAL_CREATE_STEPS,
  clampCreateStep,
} from "@/components/campaigns/wizard/create-wizard-core";

// ─── Entry preview resilience ───────────────────────────────────────────────

/**
 * How long the entry preview fetch (GET /api/campaigns/joinable/[master]) may
 * sit pending before the wizard gives up and treats it as an error.
 *
 * BUG THIS FIXES (owner report 2026-08-14): the preview fetch had no
 * AbortController/timeout at all, and the old catch only handled a REJECTED
 * or non-2xx fetch. A request that just hangs — never resolves, never
 * rejects (a stalled connection, a dropped packet, a cold-start that never
 * completes) — left `phase` at "loading" forever: an infinite spinner on
 * "Loading the campaign…" with no error and no way out except abandoning the
 * tab. This budget is generous (well past normal cold-start latency, mirrors
 * the ~30s budget lib/admin/use-admin-impersonation.ts uses for the same
 * class of problem) but finite, so the wizard always reaches a terminal
 * state — see components/access/ImpersonationGuardStates.tsx for the sibling
 * pattern this reuses (determinate wait, then an error card with Retry).
 */
export const PREVIEW_LOAD_TIMEOUT_MS = 20000;

// ─── Where the join wizard starts ───────────────────────────────────────────

/**
 * First VISIBLE step of the join wizard, for BOTH cases. The normal-vs-boosted
 * choice (fulfilment, step 1) is never brand-owned and never skipped — it is
 * always the joiner's first screen, exactly like the create wizard's. What
 * USED to vary by case was step 1; now it is BASICS_STEP (name & color, step
 * 2) — see isStepSkipped.
 */
export const JOIN_FIRST_STEP = 1;

/**
 * True when `step` is the join wizard's ONE case-dependent skip: the name &
 * color screen (BASICS_STEP) on a brand-SPONSORED replica, whose name/color
 * are brand-owned and server-stripped on commit (isStepReadOnly's step 1
 * used to encode this as a floor; now it sits in the MIDDLE of the range,
 * between the always-shown fulfilment step and the always-shown hashtags
 * step, so it needs an explicit skip check rather than a simple floor).
 */
export function isStepSkipped(brandSponsored: boolean, step: number): boolean {
  return brandSponsored && step === BASICS_STEP;
}

/**
 * Resolve an arbitrary target step to the nearest VISIBLE one, walking in
 * `direction` (+1 forward / -1 backward) over any skipped step. Used by both
 * the initial-load routing and goToStep so a Continue/Back click — or a
 * resumed/restored step — never lands on a step this campaign never shows.
 */
export function resolveVisibleStep(
  step: number,
  brandSponsored: boolean,
  direction: 1 | -1,
): number {
  let s = clampCreateStep(step);
  while (isStepSkipped(brandSponsored, s)) {
    const next = s + direction;
    if (next < 1 || next > TOTAL_CREATE_STEPS) break; // never skip past both ends
    s = next;
  }
  return s;
}

/**
 * A brand-SPONSORED replica's name/color (BASICS_STEP) plus hashtags /
 * daily-limit / pay (the steps between BASICS_STEP and CONNECT_ACCOUNTS_STEP)
 * are brand-controlled. Name/color is SKIPPED entirely (isStepSkipped); the
 * rest render READ-ONLY. The fulfilment step (1), connect-accounts step, and
 * review/notes step stay editable for BOTH campaign types. A NOT-sponsored
 * replica (standalone OR a COMMUNITY-org master) has nothing read-only —
 * every step is the creator's own.
 */
export function isStepReadOnly(brandSponsored: boolean, step: number): boolean {
  if (!brandSponsored) return false; // CASE B — all editable
  return step > BASICS_STEP && step < CONNECT_ACCOUNTS_STEP; // CASE A — hashtags/limit/pay fixed
}

/** True when the whole configuration lane (steps 2-4) is brand-fixed — i.e. the
 *  previewed master is brand-SPONSORED. */
export function isBrandReplica(brandSponsored: boolean): boolean {
  return brandSponsored;
}

// ─── Join-response interpretation (pure) ────────────────────────────────────

/**
 * The outcome of POST /api/campaigns/joinable/[id]/join, mapped from the HTTP
 * status + body to a UI phase decision. The join route returns:
 *   - 201 created / 200 already-linked → { campaignId } (open the wizard)
 *   - 403 { upgradeRequired: true }    → PLAN_CAP (show the capped screen)
 *   - 403 (no upgradeRequired)         → NOT_CREATOR (not-creator affordance)
 *   - 409                              → NAME_CONFLICT (inline error, no wizard)
 *   - 404 / other                      → error (inline error, no wizard)
 */
export type JoinOutcome =
  | { readonly kind: "ready"; readonly campaignId: string }
  | { readonly kind: "capped" }
  | { readonly kind: "notCreator"; readonly message: string }
  | { readonly kind: "error"; readonly message: string };

const DEFAULT_ERROR = "Couldn't join this campaign. Please try again.";

/**
 * Pull a human-readable message out of a join response body's `error`. The join
 * route returns `error` as EITHER a plain string (route/commit failures) OR a
 * zod `fieldErrors` object `{ field: string[] }` on a field-validation failure
 * (finishSchema.safeParse). The old string-only extraction dropped the object
 * form on the floor, so a creator who submitted, say, a bad pay field saw the
 * generic retry copy instead of WHICH field to fix (Codex R2 #6). Surface the
 * concrete field messages so the wizard can show them inline.
 */
function bodyMessage(body: unknown, fallback: string): string {
  const err = (body as { error?: unknown })?.error;
  if (typeof err === "string" && err.trim() !== "") return err;
  // zod fieldErrors: { [field]: string[] } (and a possible formErrors: string[]).
  // Collect every concrete string message, de-duplicated, and join them.
  if (err !== null && typeof err === "object") {
    const messages: string[] = [];
    for (const value of Object.values(err as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        for (const m of value) {
          if (typeof m === "string" && m.trim() !== "" && !messages.includes(m)) {
            messages.push(m);
          }
        }
      } else if (
        typeof value === "string" &&
        value.trim() !== "" &&
        !messages.includes(value)
      ) {
        messages.push(value);
      }
    }
    if (messages.length > 0) return messages.join(" ");
  }
  return fallback;
}

// ─── Entry preview interpretation (pure) ────────────────────────────────────

/**
 * The outcome of the entry PREVIEW (GET /api/campaigns/joinable/[id]) — the
 * read-only, zero-write seed for the wizard (Resolution B). The commit no
 * longer happens at entry, so a preview never yields "capped" (the plan-cap
 * check moved to FINISH); the only failures are notCreator (403) and a generic
 * error (404 master gone / anything else). A 2xx must parse into a
 * WizardCampaign or it is treated as an error (never open the wizard blank).
 */
export type PreviewOutcome =
  | {
      readonly kind: "ready";
      readonly campaign: WizardCampaign;
      /** Whether the previewed master is brand-SPONSORED (steps 2-4 read-only). */
      readonly brandSponsored: boolean;
    }
  | { readonly kind: "notCreator"; readonly message: string }
  | { readonly kind: "error"; readonly message: string };

/**
 * Whether the previewed master is BRAND-SPONSORED — i.e. its brand-controlled
 * lanes (hashtags/daily/pay) render read-only. The server sends a `brandSponsored`
 * boolean computed from the canonical isBrandSponsoredCampaign predicate (brandId
 * set AND brand.orgType !== "COMMUNITY"). The client CAN trivially tell a
 * STANDALONE master (brandId null) apart — it is never sponsored — but CANNOT
 * distinguish a COMMUNITY-org master from a real brand one (both carry a brandId,
 * and orgType is not in the payload), so it DEFERS to the flag for brand-linked
 * masters. FAIL CLOSED: a brand-linked master with a missing / non-boolean flag
 * is treated as sponsored (locked).
 */
function readBrandSponsored(body: unknown, campaign: WizardCampaign): boolean {
  if (campaign.brandId === null) return false; // standalone → never sponsored
  const flag = (body as { brandSponsored?: unknown } | null)?.brandSponsored;
  return typeof flag === "boolean" ? flag : true; // brand-linked → flag, fail closed
}

/**
 * Interpret a preview response into a UI outcome. `ok` mirrors `Response.ok`.
 * Kept pure so the wizard's entry branching is unit-testable without a DOM.
 */
export function interpretPreviewResponse(
  ok: boolean,
  status: number,
  body: unknown,
): PreviewOutcome {
  if (ok) {
    const campaign = parseWizardCampaign(body);
    if (campaign) {
      return {
        kind: "ready",
        campaign,
        brandSponsored: readBrandSponsored(body, campaign),
      };
    }
    // A 2xx we can't parse is a real failure — never open the wizard blank.
    return {
      kind: "error",
      message: "Couldn't load this campaign. Refresh and try again.",
    };
  }
  // 403 (not a creator) → the creator-required affordance; 404 / anything else
  // → inline error, the wizard must NOT open.
  if (status === 403) {
    return { kind: "notCreator", message: bodyMessage(body, DEFAULT_ERROR) };
  }
  return { kind: "error", message: bodyMessage(body, DEFAULT_ERROR) };
}

/**
 * Interpret a join response into a UI outcome. `ok` mirrors `Response.ok`
 * (2xx). Kept pure so the wizard's branching is unit-testable without a DOM.
 */
export function interpretJoinResponse(
  ok: boolean,
  status: number,
  body: unknown,
): JoinOutcome {
  if (ok) {
    const campaignId = (body as { campaignId?: unknown })?.campaignId;
    if (typeof campaignId === "string" && campaignId !== "") {
      return { kind: "ready", campaignId };
    }
    // A 2xx we can't seed from is a real failure — never open the wizard on an
    // unknown campaign.
    return {
      kind: "error",
      message: "Joined, but your campaign didn't load. Refresh and try again.",
    };
  }

  // PLAN_CAP is the only 403 that carries upgradeRequired — route it to the
  // capped/upgrade screen instead of a dead-end.
  if (status === 403) {
    if ((body as { upgradeRequired?: unknown })?.upgradeRequired === true) {
      return { kind: "capped" };
    }
    return { kind: "notCreator", message: bodyMessage(body, DEFAULT_ERROR) };
  }

  // 409 name-conflict + 404 (master gone / own campaign) + anything else →
  // inline error; the wizard must NOT open so the joiner wastes no edits.
  return { kind: "error", message: bodyMessage(body, DEFAULT_ERROR) };
}
