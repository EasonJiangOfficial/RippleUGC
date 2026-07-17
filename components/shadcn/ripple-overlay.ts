/**
 * Imperative full-screen ripple overlay — the machinery behind
 * `<RippleLoader variant="drop" />` (managed mode).
 *
 * WHY THIS EXISTS: route-level `loading.tsx` files are Suspense fallbacks —
 * React yanks them the instant content resolves, which cut the water
 * animation mid-flight (the owner-reported "animation doesn't finish before
 * everything loads in"). The animation therefore cannot live in the React
 * tree. The React component acquires/releases a refcounted, module-level
 * overlay mounted directly under document.body; releasing (= content is
 * ready) never removes the overlay abruptly — it schedules the REVEAL CREST,
 * a final wavefront whose expanding mask wipes the white veil open over the
 * already-rendered page. The choreography always completes.
 *
 * Timeline (ms from overlay creation):
 *   0–150     CALM      still white water.
 *   150–560   DROP      droplet falls (gravity easing), lands center.
 *   560–800   SPLASH    squash + one damped rebound bead.
 *   560–2960  CRESTS    three wave crests disperse: trailing crests travel
 *                       slower and fade sooner (dispersion + 1/r amplitude
 *                       decay) so the spacing between them grows — the thing
 *                       stamped concentric rings get wrong.
 *   560–1460  WOBBLE    a small damped oscillation at the point of impact.
 *   3000+     IDLE      if still held (slow load): faint, slow breathing
 *                       swells — calm water, no droplet-replay strobe.
 *   release   REVEAL    ≥120ms zero-holder grace, never before 1250ms of
 *                       play: one stronger crest launches and the veil's
 *                       mask hole rides just behind it (~820ms), then the
 *                       overlay removes itself.
 *
 * Reduced motion: a plain veil; release → 200ms opacity fade, no crests, no
 * mask. SSR-safe: acquiring on the server is a no-op returning a no-op.
 */

/* ── timeline constants (exported for tests) ────────────────────────────── */
export const RO_CALM_MS = 150
export const RO_DROP_FALL_MS = 410
export const RO_IMPACT_MS = RO_CALM_MS + RO_DROP_FALL_MS // 560
export const RO_SPLASH_MS = 240
export const RO_CREST_DELAYS_MS = [0, 210, 460] as const // after impact
export const RO_CREST_TRAVEL_MS = [1450, 1900, 2400] as const
export const RO_CREST_PEAK_OPACITY = [0.34, 0.22, 0.13] as const
export const RO_CREST_FINAL_SCALE = [1, 0.9, 0.78] as const
export const RO_WOBBLE_MS = 900
export const RO_REVEAL_READY_MS = 1250 // earliest the reveal may launch
export const RO_IDLE_AT_MS = 3000 // breathing swells if still held
export const RO_RELEASE_GRACE_MS = 120 // re-acquire window that cancels a reveal
export const RO_REVEAL_MS = 820
export const RO_REDUCED_FADE_MS = 200

/* Near-constant travel with a whisper of viscous decay — water wavefronts do
 * not ease out like UI elements. */
const WAVE_EASING = "cubic-bezier(0.25, 0.45, 0.6, 0.98)"

const STYLE_ID = "rl-overlay-style"

const overlayCss = `
@property --rl-r {
  syntax: "<percentage>";
  inherits: false;
  initial-value: 0%;
}
@keyframes rlo-drop-fall {
  0%   { transform: translate(-50%, calc(-50% - 42vh)) scale(0.9, 1.25); opacity: 0; }
  16%  { opacity: 1; }
  88%  { transform: translate(-50%, calc(-50% - 2vh)) scale(0.94, 1.18); }
  100% { transform: translate(-50%, -50%) scale(1, 1); opacity: 1; }
}
@keyframes rlo-splash {
  0%   { transform: translate(-50%, -50%) scale(1, 1); opacity: 0.9; }
  40%  { transform: translate(-50%, -50%) scale(1.5, 0.4); opacity: 0.65; }
  100% { transform: translate(-50%, -50%) scale(0.3, 0.3); opacity: 0; }
}
@keyframes rlo-rebound {
  0%   { transform: translate(-50%, -50%) scale(0.45); opacity: 0; }
  28%  { transform: translate(-50%, calc(-50% - 1.9rem)) scale(0.75); opacity: 0.75; }
  100% { transform: translate(-50%, -50%) scale(0.3); opacity: 0; }
}
/* Amplitude ∝ 1/r: hold briefly while the ridge forms at the rim, then decay
 * long before the geometric edge — no fat glowing donuts at full scale. */
@keyframes rlo-crest {
  0%   { transform: translate(-50%, -50%) scale(0.04); opacity: 0; }
  6%   { opacity: var(--rlo-peak); }
  40%  { opacity: calc(var(--rlo-peak) * 0.55); }
  75%  { opacity: calc(var(--rlo-peak) * 0.28); }
  100% { transform: translate(-50%, -50%) scale(var(--rlo-final, 1)); opacity: 0; }
}
@keyframes rlo-wobble {
  0%   { transform: translate(-50%, -50%) scale(0.2); opacity: 0.3; }
  30%  { transform: translate(-50%, -50%) scale(0.55); opacity: 0.18; }
  55%  { transform: translate(-50%, -50%) scale(0.4); opacity: 0.1; }
  80%  { transform: translate(-50%, -50%) scale(0.5); opacity: 0.05; }
  100% { transform: translate(-50%, -50%) scale(0.45); opacity: 0; }
}
@keyframes rlo-breath {
  0%   { transform: translate(-50%, -50%) scale(0.1); opacity: 0; }
  35%  { opacity: 0.09; }
  100% { transform: translate(-50%, -50%) scale(0.55); opacity: 0; }
}
@keyframes rlo-open {
  from { --rl-r: 0%; }
  to   { --rl-r: 80%; }
}
@keyframes rlo-fade {
  from { opacity: 1; }
  to   { opacity: 0; }
}
.rlo-veil {
  position: absolute;
  inset: 0;
  background: var(--background, #fff);
}
.rlo-veil.rlo-open {
  animation: rlo-open ${RO_REVEAL_MS}ms ${WAVE_EASING} both;
  -webkit-mask-image: radial-gradient(circle at 50% 50%, transparent calc(var(--rl-r) - 7%), #000 calc(var(--rl-r) + 1%));
  mask-image: radial-gradient(circle at 50% 50%, transparent calc(var(--rl-r) - 7%), #000 calc(var(--rl-r) + 1%));
}
.rlo-veil.rlo-open-fallback,
.rlo-veil.rlo-open-reduced {
  animation: rlo-fade ${RO_REVEAL_MS}ms ease-out both;
}
.rlo-veil.rlo-open-reduced { animation-duration: ${RO_REDUCED_FADE_MS}ms; }
[data-rlo-idle="false"] .rlo-breath { display: none; }
@media (prefers-reduced-motion: reduce) {
  .rlo-motion { animation: none !important; opacity: 0 !important; }
}
`

interface OverlayState {
  node: HTMLDivElement
  createdAt: number
  idleTimer: ReturnType<typeof setTimeout> | null
  reduced: boolean
}

let state: OverlayState | null = null
let holderCount = 0
let revealing = false
let revealDelayTimer: ReturnType<typeof setTimeout> | null = null
let finishTimer: ReturnType<typeof setTimeout> | null = null

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
}

function supportsMaskReveal(): boolean {
  return (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("mask-image", "radial-gradient(circle, transparent 0%, #000 1%)")
  )
}

function el(
  tag: string,
  className: string,
  style: Record<string, string> = {}
): HTMLElement {
  const node = document.createElement(tag)
  node.className = className
  node.setAttribute("aria-hidden", "true")
  for (const [key, value] of Object.entries(style)) {
    if (key.startsWith("--")) node.style.setProperty(key, value)
    else (node.style as unknown as Record<string, string>)[key] = value as string
  }
  return node
}

const centered: Record<string, string> = {
  position: "absolute",
  left: "50%",
  top: "50%",
  borderRadius: "9999px",
}

function tint(strength: number): string {
  return `color-mix(in oklab, var(--color-primary) ${strength}%, transparent)`
}

/* Asymmetric ridge: steep leading face, long trailing tail — real wavefronts
 * are not symmetric bands. Thin (≤2% of radius) so it stays a slim line even
 * fully expanded. */
function crestBackground(strength: number): string {
  return `radial-gradient(circle,
    transparent 57.4%,
    ${tint(Math.round(strength * 0.4))} 58.2%,
    ${tint(strength)} 58.8%,
    ${tint(Math.round(strength * 0.28))} 59.6%,
    transparent 60.4%)`
}

function buildChoreography(root: HTMLDivElement) {
  const stage = el("div", "rlo-stage", {
    position: "absolute",
    inset: "0",
    overflow: "hidden",
    color: "var(--color-primary)",
  })
  stage.dataset.testid = "rlo-stage"

  const drop = el("span", "rlo-motion", {
    ...centered,
    width: "14px",
    height: "14px",
    background: "var(--color-primary)",
    opacity: "0",
    animationName: "rlo-drop-fall, rlo-splash",
    animationDuration: `${RO_DROP_FALL_MS}ms, ${RO_SPLASH_MS}ms`,
    animationTimingFunction: "cubic-bezier(0.55, 0, 0.9, 0.6), ease-out",
    animationDelay: `${RO_CALM_MS}ms, ${RO_IMPACT_MS}ms`,
    animationIterationCount: "1, 1",
    animationFillMode: "both, both",
  })
  drop.dataset.testid = "rlo-drop"
  stage.appendChild(drop)

  const rebound = el("span", "rlo-motion", {
    ...centered,
    width: "7px",
    height: "7px",
    background: "var(--color-primary)",
    opacity: "0",
    animationName: "rlo-rebound",
    animationDuration: `${RO_SPLASH_MS + 120}ms`,
    animationTimingFunction: "cubic-bezier(0.2, 0.7, 0.4, 1)",
    animationDelay: `${RO_IMPACT_MS + 30}ms`,
    animationIterationCount: "1",
    animationFillMode: "both",
  })
  rebound.dataset.testid = "rlo-rebound"
  stage.appendChild(rebound)

  RO_CREST_DELAYS_MS.forEach((delay, i) => {
    const strength = Math.round(RO_CREST_PEAK_OPACITY[i] * 100)
    const crest = el("span", "rlo-motion rlo-crest", {
      ...centered,
      width: "200vmax",
      height: "200vmax",
      opacity: "0",
      background: crestBackground(strength),
      "--rlo-peak": String(RO_CREST_PEAK_OPACITY[i]),
      "--rlo-final": String(RO_CREST_FINAL_SCALE[i]),
      animationName: "rlo-crest",
      animationDuration: `${RO_CREST_TRAVEL_MS[i]}ms`,
      animationTimingFunction: WAVE_EASING,
      animationDelay: `${RO_IMPACT_MS + delay}ms`,
      animationIterationCount: "1",
      animationFillMode: "both",
    })
    crest.dataset.testid = "rlo-crest"
    crest.dataset.crestIndex = String(i)
    stage.appendChild(crest)
  })

  const wobble = el("span", "rlo-motion", {
    ...centered,
    width: "14vmax",
    height: "14vmax",
    opacity: "0",
    background: `radial-gradient(circle, transparent 52%, ${tint(14)} 57%, transparent 63%)`,
    animationName: "rlo-wobble",
    animationDuration: `${RO_WOBBLE_MS}ms`,
    animationTimingFunction: "ease-out",
    animationDelay: `${RO_IMPACT_MS}ms`,
    animationIterationCount: "1",
    animationFillMode: "both",
  })
  wobble.dataset.testid = "rlo-wobble"
  stage.appendChild(wobble)

  // Idle breathing swells (visible only once data-rlo-idle="true").
  for (const breathDelay of [0, 1750]) {
    const breath = el("span", "rlo-motion rlo-breath", {
      ...centered,
      width: "120vmax",
      height: "120vmax",
      opacity: "0",
      background: `radial-gradient(circle, transparent 55%, ${tint(9)} 58.5%, transparent 62%)`,
      animationName: "rlo-breath",
      animationDuration: "3500ms",
      animationTimingFunction: WAVE_EASING,
      animationDelay: `${breathDelay}ms`,
      animationIterationCount: "infinite",
      animationFillMode: "both",
    })
    breath.dataset.testid = "rlo-breath"
    stage.appendChild(breath)
  }

  root.appendChild(stage)
}

function createOverlay() {
  const reduced = prefersReducedMotion()
  const node = document.createElement("div")
  node.dataset.testid = "ripple-overlay"
  node.dataset.phase = reduced ? "reduced" : "running"
  node.dataset.rloIdle = "false"
  node.setAttribute("aria-hidden", "true")
  Object.assign(node.style, {
    position: "fixed",
    inset: "0",
    zIndex: "60",
    pointerEvents: "none",
    contain: "strict",
  } as Partial<CSSStyleDeclaration>)

  if (!document.getElementById(STYLE_ID)) {
    const styleEl = document.createElement("style")
    styleEl.id = STYLE_ID
    styleEl.textContent = overlayCss
    document.head.appendChild(styleEl)
  }

  const veil = el("div", "rlo-veil")
  veil.dataset.testid = "rlo-veil"
  node.appendChild(veil)

  if (!reduced) buildChoreography(node)

  document.body.appendChild(node)
  const idleTimer = reduced
    ? null
    : setTimeout(() => {
        node.dataset.rloIdle = "true"
      }, RO_IDLE_AT_MS)
  state = { node, createdAt: Date.now(), idleTimer, reduced }
}

function clearPendingReveal() {
  if (revealDelayTimer) clearTimeout(revealDelayTimer)
  revealDelayTimer = null
}

/* Timer callbacks can outlive a jsdom test environment (RTL cleanup releases
 * the overlay, then the file's environment tears down before the real-time
 * grace elapses). Post-teardown DOM access would surface as an unhandled
 * teardown error in vitest — bail out instead. */
function domAlive(): boolean {
  return typeof document !== "undefined" && !!document.body
}

function startReveal() {
  if (!domAlive() || !state || revealing) return
  revealing = true
  const { node, reduced } = state
  if (state.idleTimer) clearTimeout(state.idleTimer)
  node.dataset.phase = "revealing"
  const veil = node.querySelector<HTMLElement>(".rlo-veil")

  let duration = RO_REVEAL_MS
  if (reduced) {
    veil?.classList.add("rlo-open-reduced")
    duration = RO_REDUCED_FADE_MS
  } else {
    // The reveal crest — the wavefront the mask hole rides behind.
    const stage = node.querySelector(".rlo-stage")
    if (stage) {
      const crest = el("span", "rlo-motion", {
        ...centered,
        width: "200vmax",
        height: "200vmax",
        opacity: "0",
        background: crestBackground(38),
        "--rlo-peak": "0.38",
        animationName: "rlo-crest",
        animationDuration: `${RO_REVEAL_MS}ms`,
        animationTimingFunction: WAVE_EASING,
        animationDelay: "0ms",
        animationIterationCount: "1",
        animationFillMode: "both",
      })
      crest.dataset.testid = "rlo-reveal-crest"
      stage.appendChild(crest)
    }
    veil?.classList.add(supportsMaskReveal() ? "rlo-open" : "rlo-open-fallback")
  }

  finishTimer = setTimeout(() => {
    finishTimer = null
    state?.node.remove()
    state = null
    revealing = false
    // A holder re-acquired while the wipe was in flight: fresh surface.
    if (holderCount > 0 && domAlive()) createOverlay()
  }, duration)
}

/* One cancellable timer covers both rules: never reveal inside the re-acquire
 * grace window, and never before the choreography checkpoint. Any acquire
 * before it fires cancels it (clearPendingReveal in acquireRippleOverlay). */
function scheduleReveal() {
  clearPendingReveal()
  if (!state) return
  const elapsed = Date.now() - state.createdAt
  const wait = state.reduced
    ? RO_RELEASE_GRACE_MS
    : Math.max(RO_RELEASE_GRACE_MS, RO_REVEAL_READY_MS - elapsed)
  revealDelayTimer = setTimeout(() => {
    revealDelayTimer = null
    if (holderCount === 0) startReveal()
  }, wait)
}

/**
 * Acquire the full-screen ripple overlay. Returns a release function —
 * idempotent, call it when the caller's content is ready (unmount). The
 * overlay itself outlives every holder: it removes itself only after the
 * reveal choreography completes.
 */
export function acquireRippleOverlay(): () => void {
  if (typeof document === "undefined") return () => {}
  holderCount++
  clearPendingReveal()
  if (!state && !revealing) createOverlay()
  let released = false
  return () => {
    if (released) return
    released = true
    holderCount = Math.max(0, holderCount - 1)
    if (holderCount === 0) scheduleReveal()
  }
}

/** Test-only: hard-reset module state and remove any mounted overlay. */
export function __resetRippleOverlayForTests() {
  clearPendingReveal()
  if (finishTimer) clearTimeout(finishTimer)
  finishTimer = null
  if (state?.idleTimer) clearTimeout(state.idleTimer)
  state?.node.remove()
  document.getElementById(STYLE_ID)?.remove()
  state = null
  holderCount = 0
  revealing = false
}
