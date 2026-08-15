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
 * (CREATE_WIZARD_STEPS) and the shared WizardCampaign shape. Step 1 (name &
 * color) is handled differently per case (fix round, queued owner item):
 *   - CASE A: brand-owned, server-stripped on PATCH — the wizard skips it
 *     entirely and starts on hashtags (2), exactly as the create wizard's
 *     StepBasics-POST seam is replaced wholesale by the join seed.
 *   - CASE B: the creator's OWN name/color — the wizard now INCLUDES step 1,
 *     prefilled from the seeded replica, editable via the same PATCH contract
 *     as every other join-wizard leaf (JoinStepBasics, not StepBasics — this
 *     step already has a campaign row and PATCHes it; it never POSTs).
 * Everything here is client-safe and side-effect-free.
 */

import {
  parseWizardCampaign,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";
import { CONNECT_ACCOUNTS_STEP } from "@/components/campaigns/wizard/create-wizard-core";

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
 * First VISIBLE step for CASE A (brand replica) and the pre-load fallback
 * (used for the initial `useState` before the seeded campaign — and thus its
 * case — is known; the phase is "loading" then, so nothing renders off it).
 * Step 1 (name & color) is brand-owned there — skipped — so the joiner starts
 * on the hashtags step. The step numbering matches CREATE_WIZARD_STEPS so the
 * reused leaf "Step N" kickers and the progress rail stay in lockstep.
 */
export const JOIN_FIRST_STEP = 2;

/**
 * First VISIBLE step of the join wizard for THIS campaign, by whether the
 * previewed master is BRAND-SPONSORED (server-computed `brandSponsored`):
 *   - CASE A (brandSponsored true): step 1 is brand-owned/server-stripped — skip
 *     to hashtags (JOIN_FIRST_STEP = 2), unchanged from the original contract.
 *   - CASE B (brandSponsored false — standalone OR COMMUNITY-org): step 1 (name
 *     & color) is the creator's own editable facet — include it, joiner starts at 1.
 * FAIL CLOSED: a missing flag resolves to `true` upstream (interpretPreviewResponse),
 * so an unknown master reads as sponsored.
 */
export function joinFirstStep(brandSponsored: boolean): number {
  return brandSponsored ? JOIN_FIRST_STEP : 1;
}

/**
 * A brand-SPONSORED replica's hashtags / daily-limit / pay steps (2, 3, 4) are
 * brand-controlled — rendered read-only. The connect-accounts step (5) and the
 * review/notes step (6) stay editable for BOTH campaign types. A NOT-sponsored
 * replica (standalone OR a COMMUNITY-org master) has nothing read-only — every
 * step is the creator's own.
 */
export function isStepReadOnly(brandSponsored: boolean, step: number): boolean {
  if (!brandSponsored) return false; // CASE B — all editable
  return step > 1 && step < CONNECT_ACCOUNTS_STEP; // CASE A — steps 2..4 fixed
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
