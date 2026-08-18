/**
 * THE ONE PLACE A PLAN/TRIAL REFUSAL TURNS INTO A REACHABLE ROUTE.
 *
 * THE BUG THIS CLOSES. Six creation routes answer a plan or trial refusal with
 * `{ error, upgradeRequired: true }` — `POST /api/posts`, `POST
 * /api/posts/batch-plan`, `PATCH /api/posts/[id]`, `POST /api/campaigns`,
 * `POST /api/campaigns/connect`, `POST /api/invites/[token]/accept` — and the
 * accounts gate answers with `{ error, code, nextHref }`
 * (`lib/posts/require-linked-account-campaign.ts`). Before this module NOTHING
 * in the product read either field: `upgradeRequired` had exactly one consumer
 * (`components/campaigns/wizard/join-wizard-core.ts`, for the join wizard's
 * PLAN_CAP screen) and `nextHref` had none at all. Everywhere else the refusal
 * landed as a 4-second toast or a line of inert grey text — the creator was
 * told "upgrade" with nothing to press.
 *
 * WHY A FUNCTION AND NOT A COMPONENT. The decision ("is there a next action,
 * and where does it go") is the part that must not be re-derived per surface —
 * that re-derivation is the same failure mode `proFeaturesAvailable` was
 * introduced to end on the entitlement side. Rendering differs legitimately
 * (a wizard step, a composer panel, a planner row), so the RENDER lives in
 * `components/plan/PlanRefusalNotice.tsx` and every caller passes the result of
 * this function into it.
 *
 * ⚠️ PRESENTATION, NEVER ENFORCEMENT. Returning `null` grants nothing and
 * returning an action refuses nothing; the server re-checks on every call.
 */

/**
 * Where "manage billing" actually lives. `/billing` is a real page on this
 * epic (monthly↔yearly + portal). Settings still has a Plan card; refusals
 * exit to the dedicated page.
 */
export const PLAN_BILLING_HREF = "/billing";

/** The recognised destinations, and the sentence-case label each one gets. */
const LABELS: Readonly<Record<string, string>> = {
  "/pricing": "Choose a plan",
  "/pricing/decide": "Choose a plan",
  "/campaigns": "Set up a deal",
  "/deals": "Set up a deal",
  [PLAN_BILLING_HREF]: "Manage billing",
};

/** Where an `upgradeRequired` / `TRIAL_*` refusal sends a creator. */
const UPGRADE_HREF = "/pricing";

export interface PlanRefusalAction {
  /** An in-app path. Always starts with `/` — never an absolute URL. */
  readonly href: string;
  /** Sentence case, per the visual spec: a control is never set in caps. */
  readonly label: string;
}

/**
 * The upgrade action, for a surface that already KNOWS its refusal is an
 * entitlement one and has no server body to inspect.
 *
 * WHY IT IS EXPORTED. Three boosted upsells decide client-side, from
 * `useCreditBalance` / the boost preview, that this plan cannot boost — there
 * is no `{ error, upgradeRequired }` body for them to pass through
 * `planRefusalAction`. Before this they hard-coded the SENTENCE ("Upgrade to
 * Pro or Max") and shipped no link at all. Handing them the same object the
 * function returns is what keeps a client-side refusal and a server-side one
 * pointing at the same place with the same words; the alternative is three
 * hand-typed hrefs that drift the first time `/pricing` moves.
 *
 * ⚠️ STILL PRESENTATION, NEVER ENTITLEMENT — see the module header. Rendering
 * this grants nothing.
 */
export const PLAN_UPGRADE_ACTION: PlanRefusalAction = {
  href: UPGRADE_HREF,
  label: LABELS[UPGRADE_HREF],
};

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * The next action a refusal body earns, or `null` when it names none.
 *
 * Precedence, and the reason for it:
 *   1. `nextHref` — the ROUTE ITSELF said where to go, so it always wins over
 *      the generic upgrade guess. This is how the accounts gate points at
 *      `/campaigns` rather than selling a plan to someone whose plan is fine.
 *   2. `upgradeRequired === true`, or a `code` in the `TRIAL_*` family — the
 *      refusal is about entitlement, and `/pricing` is what resolves it.
 *   3. Anything else — `null`. A refusal with no route (a validation error, a
 *      rate limit) must NOT grow a fake button; that would be a worse dead end
 *      than the toast, because it looks like an exit and is not one.
 *
 * Same-origin paths only. A wire value is untrusted input, so an absolute URL,
 * a protocol-relative `//evil.example`, or anything that is not a plain `/…`
 * path is DROPPED rather than rendered as a link — a server bug (or a
 * compromised upstream) must not be able to plant an off-site link inside the
 * product's own error UI.
 */
export function planRefusalAction(body: unknown): PlanRefusalAction | null {
  if (!body || typeof body !== "object") return null;
  const raw = body as Record<string, unknown>;

  const nextHref = str(raw.nextHref);
  if (nextHref && nextHref.startsWith("/") && !nextHref.startsWith("//")) {
    const href = nextHref;
    return {
      href,
      // Unknown-but-valid paths still get a button — the route knows something
      // this module does not, and a generic verb beats no exit at all.
      label: LABELS[href.split("?")[0] ?? href] ?? "Continue",
    };
  }

  const code = str(raw.code);
  if (raw.upgradeRequired === true || (code && code.startsWith("TRIAL_"))) {
    return PLAN_UPGRADE_ACTION;
  }

  return null;
}
