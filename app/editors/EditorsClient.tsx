"use client";

/**
 * /editors — the public recruiting pitch for video editors (the marketing
 * front door that /become-editor, an application form, is not).
 *
 * DESIGN: Ripple V2.2 "Signal · Grid · Klein" (docs/design/ripple-v2-visual-spec.md).
 * This is a display surface in the spec's own taxonomy ("marketing"), so it is
 * allowed the poster moves the workspace is not: the near-black instrument
 * panel (--loud), the graticule, the signal trace at full amplitude, display-1
 * type. Everything else is structure: hairlines, radius 0, mono numerals, one
 * pigment. Depth stays structural (no blur, no glass, no offset plates), motion
 * is an event (one-shot reveals, no infinite loops outside RippleLoader), and
 * sub-display text on a graticule sits on an opaque shield plate.
 *
 * EVERY NUMBER ON THIS PAGE IS THE CODE'S NUMBER, not marketing's:
 *   - 3.5 credits / $3.50 per delivered edit  -> EDITOR_PAY_RATE_CENTS_V3 = 350
 *     (lib/editor/earnings.ts; not imported here because that module pulls in
 *     Prisma — __tests__/design/editors-landing-facts.test.ts pins the copy to
 *     the constant instead).
 *   - 1 credit = $1.00                        -> CREDIT_CENTS = 100
 *     (lib/credits/cash-value.ts, same guard test).
 *   - 4 credits charged to the creator        -> priceCredits("EDIT") = 4
 *     (lib/credits/rates.ts, same guard test).
 *   - 6 concurrent claims                     -> EDITOR_MAX_ACTIVE_CLAIMS = 6
 *     (lib/editor/capacity.ts, same guard test).
 *   - 24h claim window / 72h delivery window  -> imported LIVE from
 *     lib/editor/windows.ts (a pure leaf, browser-safe by design) so this page
 *     can never promise a deadline the sweep does not enforce.
 * WITHDRAWAL RAIL: PayPal only, on purpose. lib/editor/payout.ts's
 * EditorPayoutRail also has a "WISE" member, but that rail belongs to the
 * flag-gated ADMIN manual-payout screen (EDITOR_PAYOUT_ENABLED, off in every
 * environment) — no editor ever reaches it. What an editor can actually
 * configure is lib/editor/payout-account.ts's PayPal-only destination
 * (setEditorPayPalEmail; there is no Wise equivalent), so that is the only
 * rail this page may promise. __tests__/design/editors-landing-facts.test.ts
 * re-derives that from payout-account.ts's exports and fails if this drifts.
 * The W-9 / W-8BEN gate: lib/editor/withdrawal.ts (a filed tax form is
 * required before canRequest is true). The 10-credit floor is
 * EDITOR_WITHDRAWAL_MINIMUM_CREDITS. There is no auto-pay and no payout
 * SLA — requesting emails the owner; money moves by hand, if at all.
 * EDITOR_PAYOUTS_ENABLED in lib/editor/earnings.ts stays false.
 */

import Link from "next/link";
import { motion, useReducedMotion } from "framer-motion";
import {
  EDIT_REQUEST_CLAIM_WINDOW_HOURS,
  EDIT_REQUEST_DELIVERY_WINDOW_HOURS,
} from "@/lib/editor/windows";

/* Facts the guard test pins to the source constants (see header). */
const PAY_PER_EDIT_CREDITS = "3.50";
const CREDIT_VALUE_USD = "$1.00";
const CREATOR_PAYS_CREDITS = "4.00";
const RIPPLE_KEEPS_CREDITS = "0.50";
const MAX_ACTIVE_CLAIMS = 6;
const WITHDRAWAL_MINIMUM_CREDITS = "10";

/* ── Motif geometry — the ripple, cross-sectioned ─────────────────────
   One impulse at the center, a wave train decaying to both sides. Same
   plot the design-language harness draws; static for everyone except a
   single one-shot draw-on in the masthead (reduced motion: static). */
function wavePoints(
  w: number,
  h: number,
  amp: number,
  lambda: number,
  tau: number,
): string {
  const cx = w / 2;
  const cy = h / 2;
  const pts: string[] = [];
  for (let x = 0; x <= w; x += 2) {
    const d = x - cx;
    const y =
      cy -
      amp * Math.exp(-Math.abs(d) / tau) * Math.cos((2 * Math.PI * d) / lambda);
    pts.push(x + "," + y.toFixed(2));
  }
  return pts.join(" ");
}

function SignalWave({
  w,
  h,
  amp,
  lambda,
  tau,
  draw = false,
  className,
  style,
}: {
  w: number;
  h: number;
  amp: number;
  lambda: number;
  tau: number;
  /** One-shot draw-on reveal (masthead only). Never loops. */
  draw?: boolean;
  className?: string;
  style?: React.CSSProperties;
}) {
  const reduce = useReducedMotion();
  const cx = w / 2;
  const cy = h / 2;
  const animate = draw && !reduce;
  return (
    <svg
      viewBox={"0 0 " + w + " " + h}
      preserveAspectRatio="none"
      aria-hidden="true"
      className={className}
      style={style}
    >
      <line
        x1={0}
        y1={cy}
        x2={w}
        y2={cy}
        stroke="var(--loud-hairline)"
        strokeWidth={1}
        vectorEffect="non-scaling-stroke"
      />
      <line
        x1={cx}
        y1={cy - amp}
        x2={cx}
        y2={cy}
        stroke="var(--loud-link)"
        strokeWidth={1}
        strokeDasharray="2 4"
        vectorEffect="non-scaling-stroke"
      />
      <motion.polyline
        points={wavePoints(w, h, amp, lambda, tau)}
        fill="none"
        stroke="var(--loud-link)"
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
        initial={animate ? { pathLength: 0 } : false}
        animate={animate ? { pathLength: 1 } : undefined}
        transition={
          animate ? { duration: 1.4, ease: [0, 0, 0.2, 1], delay: 0.2 } : undefined
        }
      />
    </svg>
  );
}

/* ── Scroll-reveal choreography ───────────────────────────────────────
   One-shot, on entry, staggered. Reduced motion collapses everything to
   its final state (framer's useReducedMotion, checked per component). */
const EASE = [0.2, 0, 0, 1] as const;

/**
 * Server and client MUST render the same element tree here. Framer's
 * useReducedMotion() is `null` during SSR (no `window`) but resolves
 * synchronously on the client's very first render, so a JS branch that
 * swaps `motion.div` for a plain `div` diverges between server and client
 * on that first render — a hydration mismatch React explicitly does not
 * patch up, leaving the section stuck at the server's opacity:0. Always
 * render `motion.div`; `reduce` only picks the transition duration (a
 * value, not the tree shape), and the `.reveal-fx` rule in globals.css is
 * the CSS-level guarantee that content is visible even before any of this
 * JS has hydrated.
 */
export function Reveal({
  children,
  delay = 0,
  className,
}: {
  children: React.ReactNode;
  delay?: number;
  className?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className ? `reveal-fx ${className}` : "reveal-fx"}
      initial={{ opacity: 0, y: 24 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-60px" }}
      transition={reduce ? { duration: 0 } : { duration: 0.55, ease: EASE, delay }}
    >
      {children}
    </motion.div>
  );
}

/* ── Small pieces ─────────────────────────────────────────────────────── */

function SectionHead({ idx, title, note }: { idx: string; title: string; note?: string }) {
  return (
    <Reveal>
      <p className="font-mono text-micro uppercase text-themed-dim">{idx}</p>
      <h2 className="mt-3 text-heading-1 text-themed">{title}</h2>
      {note && <p className="mt-3 max-w-[52ch] text-body text-themed-muted">{note}</p>}
    </Reveal>
  );
}

/** Primary CTA. On a display surface the Klein fill is only 1.71:1 against
    the panel, so the lifted border is what gives it a shape (spec, Empty
    states). Hover darkens the fill toward the panel; press drops 1px. */
function ApplyCta({ label = "Apply to edit" }: { label?: string }) {
  return (
    <Link
      href="/become-editor"
      className="inline-flex h-11 items-center border border-[var(--loud-border)] bg-[var(--accent-fill)] px-6 text-control text-[var(--accent-fill-label)] transition-colors duration-state ease-state hover:bg-[color-mix(in_srgb,var(--accent-fill)_82%,var(--loud))] active:translate-y-px"
    >
      {label}
    </Link>
  );
}

const SPECS: Array<[string, string]> = [
  ["Pay per delivered edit", PAY_PER_EDIT_CREDITS + " CR"],
  ["One credit", CREDIT_VALUE_USD + " USD"],
  ["Active claims, max", String(MAX_ACTIVE_CLAIMS)],
  ["Delivery window", EDIT_REQUEST_DELIVERY_WINDOW_HOURS + "H FROM CLAIM"],
];

const STEPS: Array<{ idx: string; title: string; body: string }> = [
  {
    idx: "01",
    title: "Apply once",
    body: "Sign up to Ripple and apply from a single page. A person reviews every application, so approval is manual, not instant.",
  },
  {
    idx: "02",
    title: "Claim from the queue",
    body: `Creators submit footage that needs an editor and the jobs land in a shared queue. Take what fits, up to ${MAX_ACTIVE_CLAIMS} at a time.`,
  },
  {
    idx: "03",
    title: `Deliver inside ${EDIT_REQUEST_DELIVERY_WINDOW_HOURS} hours`,
    body: "The clock starts when you claim, not when the job is posted. The deadline is written onto the job the moment you take it.",
  },
  {
    idx: "04",
    title: "Watch the balance move",
    body: `Every delivered edit adds ${PAY_PER_EDIT_CREDITS} credits to your editor balance, and a credit is a dollar.`,
  },
];

const RULES: Array<{ figure: string; title: string; body: string }> = [
  {
    figure: String(MAX_ACTIVE_CLAIMS),
    title: "Active claims at once",
    body: "Deliver one to take another. The cap keeps every claimed job a job that actually ships.",
  },
  {
    figure: EDIT_REQUEST_CLAIM_WINDOW_HOURS + "H",
    title: "Claim window",
    body: "A job nobody takes is cancelled and refunded to the creator. The queue never silts up with dead work.",
  },
  {
    figure: EDIT_REQUEST_DELIVERY_WINDOW_HOURS + "H",
    title: "Delivery deadline",
    body: "Measured from your claim. Miss it and the job is released back to the queue, so claim what you can finish.",
  },
  {
    figure: "1:1",
    title: "Credits to dollars",
    body: "One credit is one US dollar. The rate on the job is the rate on your balance, with nothing to decode.",
  },
];

/* ── The page ─────────────────────────────────────────────────────────── */

export function EditorsClient() {
  return (
    <div className="min-h-screen bg-[var(--background)] text-themed">
      {/* ── Nav — this route is shell-less; it carries its own minimal bar.
             Sits on the display surface, so links use the loud palette.

             THE LOGO IS THE WHITE LOCKUP, UNCONDITIONALLY — no dark: swap.
             `.surface-display` paints --loud (#0C1428), and app/globals.css
             defines that SAME hex in both the `.light` block and the `.dark`
             one ("an instrument screen does not change with the room lights").
             A `dark:hidden` / `hidden dark:block` pair here would hide the
             white lockup in Day and leave the black one invisible on the
             near-black panel. Same call, same reason, as the AuthShell mobile
             masthead band (components/auth/AuthShell.tsx:29). */}
      <header className="surface-display">
        <nav className="mx-auto flex h-14 w-full max-w-[1200px] items-center justify-between px-5 sm:px-8">
          <Link href="/" aria-label="Ripple home" className="flex items-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-white.webp"
              alt="Ripple"
              className="h-6 w-auto sm:h-7"
              width={1353}
              height={341}
            />
          </Link>
          {/* `For creators` is the only way back to the creator-facing site
              besides the lockup, so it may NOT be hidden on mobile — it used
              to carry `hidden sm:inline`, which left a phone with just
              Sign in / Apply and no route out of the editor funnel. */}
          <div className="flex items-center gap-4 sm:gap-5">
            <Link
              href="/"
              className="text-control text-[var(--loud-muted)] transition-colors duration-state ease-state hover:text-[var(--loud-text)]"
            >
              For creators
            </Link>
            <Link
              href="/login"
              className="text-control text-[var(--loud-muted)] transition-colors duration-state ease-state hover:text-[var(--loud-text)]"
            >
              Sign in
            </Link>
            <Link
              href="/become-editor"
              className="inline-flex h-8 items-center border border-[var(--loud-border)] bg-[var(--accent-fill)] px-4 text-control text-[var(--accent-fill-label)] transition-colors duration-state ease-state hover:bg-[color-mix(in_srgb,var(--accent-fill)_82%,var(--loud))] active:translate-y-px"
            >
              Apply
            </Link>
          </div>
        </nav>
        <div className="h-px w-full bg-[var(--loud-hairline)]" />

        {/* ── Masthead — the one poster moment. Display fill + graticule +
               the signal drawn once. All sub-display text is shielded. */}
        <section className="graticule relative overflow-hidden">
          <div className="mx-auto w-full max-w-[1200px] px-5 pb-40 pt-12 sm:px-8 sm:pt-16 lg:pb-44">
            <Reveal>
              <p className="inline-block shield px-2 py-1 font-mono text-micro uppercase text-[var(--loud-muted)]">
                Ripple editor marketplace
              </p>
            </Reveal>
            <Reveal delay={0.08}>
              {/* The break is controlled so the display line never snaps
                  mid-phrase; on mobile the clamp floor wraps it naturally. */}
              <h1 className="mt-6 text-display-1 text-[var(--loud-text)]">
                Claim the job.
                <br className="hidden sm:block" />{" "}
                Cut it. Get paid.
              </h1>
            </Reveal>

            <div className="mt-10 grid grid-cols-1 gap-10 lg:grid-cols-[3fr_2fr] lg:gap-16">
              <div>
                <Reveal delay={0.16}>
                  <p className="inline-block max-w-[46ch] shield p-3 text-body text-[var(--loud-muted)]">
                    Ripple&apos;s creators submit short-form footage that needs
                    an editor. You take the jobs you want from a live queue,
                    deliver inside the window, and earn credits that withdraw as
                    dollars.
                  </p>
                </Reveal>
                <Reveal delay={0.24}>
                  <div className="mt-7 flex flex-wrap items-center gap-4">
                    <ApplyCta />
                    <a
                      href="#ledger"
                      className="inline-flex h-11 items-center border border-[var(--loud-border)] shield px-6 text-control text-[var(--loud-text)] transition-colors duration-state ease-state hover:border-[var(--loud-link)] active:translate-y-px"
                    >
                      See the numbers
                    </a>
                  </div>
                </Reveal>
              </div>

              {/* Spec plate — the job, as an instrument readout. Opaque panel
                  (its own shield) so the grid never runs under the figures. */}
              <Reveal delay={0.3}>
                <dl className="shield border border-[var(--loud-hairline)]">
                  <div className="border-b border-[var(--loud-hairline)] px-4 py-2.5">
                    <span className="font-mono text-micro uppercase text-[var(--loud-muted)]">
                      The job, on paper
                    </span>
                  </div>
                  {SPECS.map(([label, value]) => (
                    <div
                      key={label}
                      className="flex items-baseline justify-between gap-6 border-b border-[var(--loud-hairline)] px-4 py-3 last:border-b-0"
                    >
                      <dt className="text-body-sm text-[var(--loud-muted)]">{label}</dt>
                      <dd className="nums font-mono text-body text-[var(--loud-text)]">
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </Reveal>
            </div>
          </div>

          {/* Readout band — the ripple cross-sectioned, drawn once. */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-36">
            <SignalWave
              w={1200}
              h={144}
              amp={52}
              lambda={64}
              tau={220}
              draw
              style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
            />
            <span className="absolute bottom-3 left-5 shield px-2 py-1 font-mono text-micro uppercase text-[var(--loud-muted)] sm:left-8">
              Edit queue / live trace
            </span>
            <span className="absolute bottom-3 right-5 shield px-2 py-1 font-mono text-micro uppercase text-[var(--loud-muted)] sm:right-8">
              T+{EDIT_REQUEST_DELIVERY_WINDOW_HOURS}H
            </span>
          </div>
        </section>
      </header>

      <main>
        {/* ── 01 · The loop ─────────────────────────────────────────── */}
        <section id="how" className="mx-auto w-full max-w-[1200px] px-5 py-20 sm:px-8 sm:py-28">
          <SectionHead
            idx="01 / The loop"
            title="Four steps, no meetings"
            note="No briefs to chase and no clients to invoice. The queue is the whole relationship."
          />
          <div className="mt-12">
            {STEPS.map((step, i) => (
              <Reveal key={step.idx} delay={i * 0.06}>
                <div className="grid grid-cols-1 gap-3 border-t border-[var(--hairline)] py-6 last:border-b sm:grid-cols-[80px_1fr_2fr] sm:gap-8 sm:py-8">
                  <span className="nums font-mono text-mono-data text-themed-dim">
                    {step.idx}
                  </span>
                  <h3 className="text-heading-3 text-themed">{step.title}</h3>
                  <p className="max-w-[56ch] text-body text-themed-muted">{step.body}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </section>

        {/* ── 02 · The money ────────────────────────────────────────── */}
        <section id="ledger" className="border-t border-[var(--hairline)]">
          <div className="mx-auto grid w-full max-w-[1200px] grid-cols-1 gap-12 px-5 py-20 sm:px-8 sm:py-28 lg:grid-cols-[2fr_3fr] lg:gap-16">
            <SectionHead
              idx="02 / The money"
              title="One edit, itemised"
              note="The whole price list is four lines, and every figure is the number the system actually enforces."
            />
            <Reveal delay={0.1} className="self-center">
              {/* The frame: 1px load-bearing border + a second hairline at a
                  5px offset. A technical drawing's registration frame. */}
              <div
                className="border border-[var(--border-strong)] bg-[var(--surface)]"
                style={{ outline: "1px solid var(--hairline)", outlineOffset: "5px" }}
              >
                <div className="border-b border-[var(--hairline)] px-5 py-3">
                  <span className="font-mono text-micro uppercase text-themed-muted">
                    Rate card / per edit
                  </span>
                </div>
                <dl className="nums font-mono">
                  {(
                    [
                      ["Creator pays", CREATOR_PAYS_CREDITS + " CR"],
                      ["You earn", PAY_PER_EDIT_CREDITS + " CR"],
                      ["Ripple keeps", RIPPLE_KEEPS_CREDITS + " CR"],
                    ] as const
                  ).map(([label, value]) => (
                    <div
                      key={label}
                      className="flex items-baseline justify-between gap-6 border-b border-[var(--hairline)] px-5 py-3.5"
                    >
                      <dt className="text-body-sm text-themed-muted">{label}</dt>
                      <dd className={
                        label === "You earn"
                          ? "text-heading-3 text-[var(--link)]"
                          : "text-body text-themed"
                      }>
                        {value}
                      </dd>
                    </div>
                  ))}
                  <div className="flex items-baseline justify-between gap-6 px-5 py-3.5">
                    <dt className="text-body-sm text-themed-muted">1 credit</dt>
                    <dd className="text-body text-themed">{CREDIT_VALUE_USD} USD</dd>
                  </div>
                </dl>
              </div>
              <p className="mt-6 max-w-[58ch] text-body-sm text-themed-muted">
                Credits accrue to your editor balance as you deliver. When you
                want cash, you request a withdrawal. Requesting does not send
                money. Ripple pays your PayPal by hand, so it is not instant.
                No auto-pay, no SLA. The minimum is {WITHDRAWAL_MINIMUM_CREDITS}{" "}
                credits. A tax form (W-9 in the US, W-8BEN elsewhere) must be
                on file first.
              </p>
            </Reveal>
          </div>
        </section>

        {/* ── 03 · The discipline ───────────────────────────────────── */}
        <section id="rules" className="border-t border-[var(--hairline)]">
          <div className="mx-auto w-full max-w-[1200px] px-5 py-20 sm:px-8 sm:py-28">
            <SectionHead
              idx="03 / The discipline"
              title="The queue keeps time"
              note="Hard limits are what make the work real: every job in the queue is funded, deadlined, and refundable."
            />
            <div className="mt-12 grid grid-cols-1 sm:grid-cols-2">
              {RULES.map((rule, i) => (
                <Reveal key={rule.title} delay={i * 0.06}>
                  <div className="flex h-full gap-6 border-t border-[var(--hairline)] py-7 sm:pr-10">
                    <span className="nums w-20 shrink-0 font-mono text-heading-1 text-[var(--link)]">
                      {rule.figure}
                    </span>
                    <div>
                      <h3 className="text-body font-medium text-themed">{rule.title}</h3>
                      <p className="mt-1.5 max-w-[44ch] text-body-sm text-themed-muted">
                        {rule.body}
                      </p>
                    </div>
                  </div>
                </Reveal>
              ))}
            </div>
          </div>
        </section>

        {/* ── Closing band — display surface, signal at full amplitude. ── */}
        <section className="surface-display graticule relative overflow-hidden">
          <div className="pointer-events-none absolute inset-0">
            <SignalWave
              w={1200}
              h={420}
              amp={140}
              lambda={80}
              tau={260}
              style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0.5 }}
            />
          </div>
          <div className="relative mx-auto flex w-full max-w-[1200px] flex-col items-start gap-8 px-5 py-24 sm:px-8 sm:py-32">
            <Reveal>
              <h2 className="text-display-2 text-[var(--loud-text)]">
                The queue is open.
              </h2>
            </Reveal>
            <Reveal delay={0.1}>
              <div className="flex flex-wrap items-center gap-5">
                <ApplyCta />
                <span className="shield px-2 py-1 text-body-sm text-[var(--loud-muted)]">
                  Already approved?{" "}
                  <Link
                    href="/login"
                    className="text-[var(--loud-link)] underline underline-offset-4"
                  >
                    Sign in
                  </Link>
                </span>
              </div>
            </Reveal>
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--hairline)]">
        <div className="mx-auto flex w-full max-w-[1200px] flex-wrap items-center justify-between gap-4 px-5 py-8 sm:px-8">
          <span className="font-mono text-micro uppercase text-themed-dim">
            Ripple / editors
          </span>
          <div className="flex items-center gap-6">
            <Link href="/" className="text-control text-themed-muted transition-colors duration-state ease-state hover:text-themed">
              For creators
            </Link>
            <Link href="/privacy" className="text-control text-themed-muted transition-colors duration-state ease-state hover:text-themed">
              Privacy
            </Link>
            <Link href="/terms" className="text-control text-themed-muted transition-colors duration-state ease-state hover:text-themed">
              Terms
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
