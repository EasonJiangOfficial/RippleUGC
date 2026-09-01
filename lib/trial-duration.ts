/**
 * ═══ HOW LONG THE FREE TRIAL RUNS. ONE NUMBER, IN A LEAF MODULE. ═══════════
 *
 * Seven days, in milliseconds. It is what every writer of `User.trialEndsAt`
 * stamps (lib/stripe.ts at registration, lib/auth.ts,
 * lib/plan/creator-trial-grant.ts, lib/connected-account/trial-restore.ts) and
 * what `isTrialOver` (lib/trial-gate.ts) compares `now` against.
 *
 * ⚠️ IT IS A DEADLINE AGAIN (owner, 2026-08-31). Overriding his own 2026-08-15
 * ruling in his own words: *"When I said there was no clock, I didn't think
 * about the system enough back then. Override that and implement the seven-day
 * trial thing again"*. Between 08-15 and 08-31 this value was inert — an
 * arbitrary offset on a marker nothing compared to the clock. Changing it now
 * changes when every trial ends.
 *
 * ═══ ⚠️ WHY IT HAS A FILE TO ITSELF ═══════════════════════════════════════
 * It lived in `lib/stripe.ts`, which CONSTRUCTS THE STRIPE SDK — so a client
 * component that wanted to render "3 days left in your trial" had to pull that
 * SDK into the browser bundle to learn the number 7. Moving it into
 * `lib/trial-gate.ts` fixed the bundle and bought an IMPORT CYCLE instead
 * (`components/inspiration/__tests__/no-import-cycles.test.ts` flagged
 * lib/stripe.ts), and a cycle through a module half the app imports for money
 * is a latent "Cannot access 'X' before initialization" — a white screen, not
 * a warning.
 *
 * So this is the shared LEAF the guard asks for, modelled on
 * `components/inspiration/trending-item.ts`: it imports NOTHING — not a type,
 * not a sibling — so nothing can ever cycle through it. `lib/trial-gate.ts`
 * and `lib/stripe.ts` both re-export it, so every module that already reads
 * the constant off either of them keeps working untouched.
 *
 * ⚠️ DO NOT WRITE AN IMPORT STATEMENT INSIDE A COMMENT IN THIS FILE OR ITS TWO
 * RE-EXPORTERS. The cycle guard's regex does not strip comments, so a spelled
 * out `import ... from "@/lib/…"` in prose becomes a real edge in its graph.
 *
 * ⛔ DO NOT ADD AN IMPORT TO THIS FILE. That is the whole property it has.
 */
export const TRIAL_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
