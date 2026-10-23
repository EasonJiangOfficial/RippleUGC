/**
 * ENGLISH — the `editors.*` block of the `landing` namespace: every word on
 * `/editors` (`app/editors/EditorsClient.tsx`), the public recruiting pitch
 * for video editors.
 *
 * ═══ WHY IT IS IN `landing` AND NOT ITS OWN NAMESPACE ═════════════════════
 * `/editors` is a MARKETING page, the same species as `/`. It is read by
 * somebody with no account at all, so it can never use the `workspace`,
 * `jobs`, `marketplace` or `earnings` namespaces, which describe the app an
 * approved editor is already inside. One more fragment of `landing` is the
 * whole change; no fifth mechanism, no sixth namespace.
 *
 * It is a FRAGMENT, not a namespace. `lib/i18n/en/landing/index.ts` spreads it
 * beside `landingPage`, `landingDemo` and `landingPricing`; a key defined
 * twice across the four is a TYPE error there, not a silent last-one-wins.
 * Every key here is under `editors.` for exactly that reason.
 *
 * ═══ THE THREE DATA ARRAYS ════════════════════════════════════════════════
 * `SPECS`, `STEPS` and `RULES` used to be module-level `const` arrays of
 * English prose in `EditorsClient.tsx`. `__tests__/design/editor-surface-is-
 * translated.test.ts` reads JSX text, copy attributes and `toast.*` args, so
 * it CANNOT see a string literal inside an array initialiser: a guard-only
 * sweep of that file would have gone green with a third of the page still in
 * English. The arrays are now built inside the component from these keys.
 *
 * ═══ WHAT IS DELIBERATELY *NOT* HERE ══════════════════════════════════════
 * Annotated `i18n-exempt` at the call site instead, because it is the same in
 * all five languages:
 *
 *   · The `<img alt="Ripple">` wordmark. A brand name, not a word.
 *   · The mono readouts: `3.50 CR`, `6`, `24H`, `72H`, `T+72H`, `1:1`. Digits
 *     and a unit code. `H FROM CLAIM` is NOT one of these — those are English
 *     words, so it is `editors.specs.deliveryValue` with an `{hours}` token.
 *
 * ⚠️ EVERY FIGURE ARRIVES AS A `{token}`, NEVER GLUED ON IN JSX.
 * `translate()` wraps each substituted value in FSI…PDI, which is the only
 * reason `$1.00 USD` does not render as `USD 1.00$` for an Urdu reader. So
 * `editors.rate.creditValue` is `"{value} USD"` and not a bare ` USD` text
 * node beside `{CREDIT_VALUE_USD}`. Same for `{max}`, `{hours}`, `{credits}`
 * and `{minimum}`.
 *
 * ⚠️ THE WITHDRAWAL PARAGRAPH IS LOAD-BEARING AND IS GUARDED.
 * `__tests__/design/editors-landing-facts.test.ts` reads
 * `editors.rate.withdrawal` and fails it if it ever promises a rail an editor
 * cannot configure (PayPal only, never Wise), auto-pay, or an SLA. Recruiting
 * copy may not out-promise `components/finances`' in-app earnings screen.
 */
export const landingEditors = {
  // ─── Nav (this route is shell-less and carries its own bar) ─────────────
  "editors.nav.home": "Ripple home",
  "editors.nav.forCreators": "For creators",
  "editors.nav.signIn": "Sign in",
  "editors.nav.apply": "Apply",

  // ─── The primary CTA, rendered twice (masthead and closing band) ────────
  "editors.cta.apply": "Apply to edit",

  // ─── Masthead ───────────────────────────────────────────────────────────
  "editors.hero.eyebrow": "Ripple editor marketplace",
  // Two keys, one per visual line: the display line is broken on purpose so
  // it never snaps mid-phrase, and a translator must be able to rebalance the
  // two halves for their own language.
  "editors.hero.titleLine1": "Claim the job.",
  "editors.hero.titleLine2": "Cut it. Get paid.",
  "editors.hero.body":
    "Ripple's creators submit short-form footage that needs an editor. You take the jobs you want from a live queue, deliver inside the window, and earn credits that withdraw as dollars.",
  "editors.hero.seeNumbers": "See the numbers",

  // ─── Spec plate ─────────────────────────────────────────────────────────
  "editors.specs.heading": "The job, on paper",
  "editors.specs.pay": "Pay per delivered edit",
  "editors.specs.credit": "One credit",
  "editors.specs.claims": "Active claims, max",
  "editors.specs.delivery": "Delivery window",
  /* The one SPEC VALUE that is words rather than digits.
     ⚠️ THE `H` IS INSIDE THE `{hours}` VALUE, NOT WRITTEN HERE. `"{hours}H"`
     puts the isolated digits and the bare `H` in two separate left-to-right
     runs, and an Urdu paragraph orders those right to left: the plate read
     `H24`. Seen rendered. The unit travels with the figure inside one isolate,
     so the call site passes `"24H"`. */
  "editors.specs.deliveryValue": "{hours} FROM CLAIM",

  // ─── Readout band ───────────────────────────────────────────────────────
  "editors.trace.label": "Edit queue / live trace",

  // ─── 01 · The loop ──────────────────────────────────────────────────────
  "editors.loop.idx": "01 / The loop",
  "editors.loop.title": "Four steps, no meetings",
  "editors.loop.note":
    "No briefs to chase and no clients to invoice. The queue is the whole relationship.",

  // The `STEPS` array. The `01`–`04` rail numerals stay in the component:
  // they are digits, and they index the rows this file names.
  "editors.steps.apply.title": "Apply once",
  "editors.steps.apply.body":
    "Sign up to Ripple and apply from a single page. A person reviews every application, so approval is manual, not instant.",
  "editors.steps.claim.title": "Claim from the queue",
  "editors.steps.claim.body":
    "Creators submit footage that needs an editor and the jobs land in a shared queue. Take what fits, up to {max} at a time.",
  "editors.steps.deliver.title": "Deliver inside {hours} hours",
  "editors.steps.deliver.body":
    "The clock starts when you claim, not when the job is posted. The deadline is written onto the job the moment you take it.",
  "editors.steps.balance.title": "Watch the balance move",
  "editors.steps.balance.body":
    "Every delivered edit adds {credits} credits to your editor balance, and a credit is a dollar.",

  // ─── 02 · The money ─────────────────────────────────────────────────────
  "editors.money.idx": "02 / The money",
  "editors.money.title": "One edit, itemised",
  "editors.money.note":
    "The whole price list is four lines, and every figure is the number the system actually enforces.",

  "editors.rate.heading": "Rate card / per edit",
  "editors.rate.creatorPays": "Creator pays",
  "editors.rate.youEarn": "You earn",
  "editors.rate.rippleKeeps": "Ripple keeps",
  "editors.rate.oneCredit": "1 credit",
  "editors.rate.creditValue": "{value} USD",
  "editors.rate.withdrawal":
    "Credits accrue to your editor balance as you deliver. When you want cash, you request a withdrawal. Requesting does not send money. Ripple pays your PayPal by hand, so it is not instant. No auto-pay, no SLA. The minimum is {minimum} credits. A tax form (W-9 in the US, W-8BEN elsewhere) must be on file first.",

  // ─── 03 · The discipline ────────────────────────────────────────────────
  "editors.discipline.idx": "03 / The discipline",
  "editors.discipline.title": "The queue keeps time",
  "editors.discipline.note":
    "Hard limits are what make the work real: every job in the queue is funded, deadlined, and refundable.",

  // The `RULES` array. Its `figure` column (6, 24H, 72H, 1:1) stays in the
  // component: digits and a unit letter, the same exemption as the mono
  // readouts above.
  "editors.rules.claims.title": "Active claims at once",
  "editors.rules.claims.body":
    "Deliver one to take another. The cap keeps every claimed job a job that actually ships.",
  "editors.rules.claimWindow.title": "Claim window",
  "editors.rules.claimWindow.body":
    "A job nobody takes is cancelled and refunded to the creator. The queue never silts up with dead work.",
  "editors.rules.delivery.title": "Delivery deadline",
  "editors.rules.delivery.body":
    "Measured from your claim. Miss it and the job is released back to the queue, so claim what you can finish.",
  "editors.rules.parity.title": "Credits to dollars",
  "editors.rules.parity.body":
    "One credit is one US dollar. The rate on the job is the rate on your balance, with nothing to decode.",

  // ─── Closing band ───────────────────────────────────────────────────────
  "editors.closing.title": "The queue is open.",
  "editors.closing.alreadyApproved": "Already approved?",

  // ─── Footer ─────────────────────────────────────────────────────────────
  "editors.footer.wordmark": "Ripple / editors",
  "editors.footer.privacy": "Privacy",
  "editors.footer.terms": "Terms",
} as const;
