/**
 * The CINEMA candidate's stylesheet, as one string injected by the component.
 *
 * Raw CSS rather than utility classes on purpose, and it is not laziness in
 * reverse. This surface needs `clamp()` display ramps, `color-mix()`, keyframes
 * and a `prefers-reduced-motion` gate. Tailwind 3.4.19 compiles the
 * `bg-[var(--x)]/NN` form to zero CSS, so opacity over a custom property has to
 * be `color-mix()` anyway, and expressing the rest as arbitrary values would be
 * longer and harder to read than the CSS it generates.
 *
 * ONE VISUAL WORLD, and this is a deliberate exception to the app's light/dark
 * pairing. Everything here is painted explicitly, so the host theme (the
 * `dark` class the provider puts on the root element) changes nothing: the
 * page looks identical on both grounds. A screening room that turns into white
 * paper when the viewer's OS says "light" is not a screening room. This is the
 * one surface in the product that may commit, because it is the one surface
 * that is not part of the app shell.
 *
 * Contrast floor: every text/background pair here is at or above WCAG AA 4.5,
 * measured in the browser, not estimated. The dimmest token is `--ink-3`.
 */
export const CINEMA_CSS = `
.cin-root{
  --stage:#08090b;
  --stage-2:#0e1013;
  --ink:#ffffff;
  --ink-2:#d7dde6;
  --ink-3:#a2acb9;
  --line:rgba(255,255,255,.12);
  --blue:#0a66ed;
  --blue-ink:#7fb2ff;
  --console-h:88px;
  --chrome-h:60px;
  position:relative;
  min-height:100svh;
  background:var(--stage);
  color:var(--ink-2);
  font-family:var(--font-inter),system-ui,-apple-system,sans-serif;
  overflow-x:hidden;
  -webkit-font-smoothing:antialiased;
}
.cin-root *{box-sizing:border-box}
.cin-root :focus-visible{outline:2px solid var(--blue-ink);outline-offset:3px;border-radius:2px}

/* Chrome: the wordmark and the one outbound link. Both were below AA before
   (2.45:1 slate-400 on slate-50); the link now sits on --ink-3. */
/* Fixed height, so --chrome-h below is a fact rather than a guess: the stage
   subtracts it to size the screen against the space that is genuinely free. */
.cin-chrome{display:flex;align-items:center;justify-content:space-between;gap:1rem;
  height:var(--chrome-h);padding:0 clamp(1.25rem,5vw,4.5rem)}
.cin-mark{height:19px;width:auto;display:block}
.cin-chrome-link{font-size:.8125rem;color:var(--ink-3);text-decoration:none;
  text-underline-offset:3px;transition:color .18s ease}
.cin-chrome-link:hover{color:var(--ink);text-decoration:underline}

/* ── The stage ───────────────────────────────────────────────────────────── */
/* min-height + a console-sized bottom pad, so the screen can be sized against
   the space that is actually left rather than against a guessed svh fraction.
   The fixed console never covers the video at any viewport height. */
.cin-stage{display:grid;gap:clamp(1.75rem,4vw,4rem);align-items:center;
  min-height:calc(100svh - var(--chrome-h));
  padding:clamp(.5rem,2vw,2rem) clamp(1.25rem,5vw,4.5rem) calc(var(--console-h) + 1rem)}
@media(min-width:1024px){
  .cin-stage{grid-template-columns:minmax(0,1fr) auto;
    padding-left:clamp(2rem,6vw,6rem);padding-right:clamp(2rem,4vw,4rem)}
}
.cin-rail{min-width:0;display:flex;flex-direction:column}
.cin-rail-mid{min-width:0}
@media(min-width:1024px){
  .cin-rail{align-self:stretch;justify-content:space-between;
    padding-block:clamp(1rem,3vh,3rem)}
}
.cin-eyebrow{margin:0;font-family:var(--font-mono),ui-monospace,monospace;
  font-size:.6875rem;letter-spacing:.3em;text-transform:uppercase;color:var(--ink-3)}

/* STATEMENT MOMENT 1 — the title card. Libre Caslon Display at up to 7rem is
   the app's existing display face (--font-display, already loaded in
   app/layout.tsx for marketing copy), so this costs no new font and no new
   dependency. */
.cin-title{margin:.34em 0 0;font-family:var(--font-display),Georgia,"Times New Roman",serif;
  font-weight:400;font-size:clamp(2.55rem,7.2vw,7rem);line-height:.9;
  letter-spacing:-.018em;color:var(--ink);overflow-wrap:break-word;text-wrap:balance}
.cin-sub{margin:1.1rem 0 0;font-size:clamp(1rem,1.2vw,1.1875rem);line-height:1.5;
  color:var(--ink-2);max-width:36ch}
.cin-facts{display:flex;flex-wrap:wrap;align-items:center;gap:.55rem .9rem;
  margin:1.6rem 0 0;padding:0;list-style:none;font-size:.8125rem;color:var(--ink-3)}
.cin-chip{display:inline-flex;align-items:center;gap:.4rem;border:1px solid var(--line);
  border-radius:999px;padding:.28rem .7rem;color:var(--ink-2);font-size:.75rem}
.cin-cue{display:inline-flex;align-items:center;gap:.45rem;margin-top:2rem;
  font-family:var(--font-mono),ui-monospace,monospace;font-size:.6875rem;letter-spacing:.22em;
  text-transform:uppercase;color:var(--ink-3);text-decoration:none;
  border-bottom:1px solid var(--line);padding-bottom:.45rem;transition:color .18s ease}
.cin-cue:hover{color:var(--ink)}

/* STATEMENT MOMENT 2 — the projector bleed. The video's own poster, blurred
   and dimmed, lighting the stage behind the screen. A static image with a
   filter: no animation, so it costs the motion budget nothing and needs no
   reduced-motion escape. */
.cin-screen{position:relative;display:flex;align-items:center;justify-content:center;
  justify-self:center;max-width:100%;min-height:0}
.cin-glow{position:absolute;inset:-14%;width:128%;height:128%;object-fit:cover;
  filter:blur(70px) saturate(1.8);opacity:.4;pointer-events:none;z-index:0;
  border-radius:999px}
.cin-video{position:relative;z-index:1;display:block;height:100%;width:auto;
  max-width:100%;background:#000;border:1px solid rgba(255,255,255,.15);border-radius:3px;
  box-shadow:0 44px 120px -34px rgba(0,0,0,.95)}
@media(min-width:1024px){.cin-video{height:min(82svh,900px)}}
.cin-noscreen{position:relative;z-index:1;display:flex;flex-direction:column;align-items:center;
  justify-content:center;gap:.9rem;height:100%;aspect-ratio:9/16;max-width:100%;
  border:1px dashed rgba(255,255,255,.22);border-radius:3px;color:var(--ink-3);
  text-align:center;padding:1.5rem;font-size:.875rem;line-height:1.5}
@media(min-width:1024px){.cin-noscreen{height:min(82svh,900px)}}

/* ── The brief ───────────────────────────────────────────────────────────── */
.cin-brief{background:var(--stage-2);border-top:1px solid var(--line);display:grid;
  gap:clamp(2.5rem,4vw,4rem);
  padding:clamp(2.75rem,7vw,6rem) clamp(1.25rem,5vw,4.5rem) calc(var(--console-h) + 2.5rem)}
@media(min-width:1024px){
  .cin-brief{grid-template-columns:minmax(0,1.15fr) minmax(0,.85fr);
    padding-left:clamp(2rem,6vw,6rem)}
  .cin-brief-solo{grid-template-columns:minmax(0,1fr)}
}
.cin-col{min-width:0}
.cin-label{margin:0 0 1.25rem;font-family:var(--font-mono),ui-monospace,monospace;
  font-size:.6875rem;letter-spacing:.3em;text-transform:uppercase;color:var(--ink-3)}

/* STATEMENT MOMENT 3 — the post, set as the artifact it is. Monospace, one
   blue rule down the left, the hashtags typeset in the blue that carries them
   as part of the same block, because that is exactly how they publish. */
.cin-post{border-left:2px solid var(--blue);padding-left:clamp(1rem,2vw,1.75rem)}
.cin-post p{margin:0;font-family:var(--font-mono),ui-monospace,monospace;
  font-size:clamp(.9375rem,1.05vw,1.0625rem);line-height:1.8;white-space:pre-wrap;
  overflow-wrap:break-word;color:var(--ink)}
.cin-post .cin-tags{margin-top:1.7em;color:var(--blue-ink)}
.cin-post .cin-blank{color:var(--ink-3);font-style:italic}
.cin-post-foot{margin:1.5rem 0 0;padding-left:clamp(1rem,2vw,1.75rem);font-size:.8125rem;
  line-height:1.6;color:var(--ink-3)}

.cin-ref{display:flex;gap:clamp(1rem,1.6vw,1.5rem);align-items:flex-start}
.cin-ref-thumb{flex:0 0 116px;width:116px;aspect-ratio:9/16;object-fit:cover;display:block;
  border-radius:3px;border:1px solid var(--line);background:#000}
.cin-ref-fallback{flex:0 0 116px;width:116px;aspect-ratio:9/16;border-radius:3px;
  border:1px solid var(--line);background:#000;display:flex;align-items:center;
  justify-content:center;color:var(--ink-3)}
.cin-ref-body{min-width:0}
.cin-ref-title{margin:0;font-size:1rem;font-weight:500;line-height:1.4;color:var(--ink)}
.cin-ref-by{margin:.45rem 0 0;font-size:.8125rem;color:var(--ink-3)}
.cin-stats{display:flex;flex-wrap:wrap;gap:1.1rem 1.5rem;margin:1.15rem 0 0;padding:0;list-style:none}
.cin-stat-n{display:block;font-family:var(--font-display),Georgia,serif;font-size:1.55rem;
  line-height:1;color:var(--ink)}
.cin-stat-l{display:block;margin-top:.4rem;font-family:var(--font-mono),ui-monospace,monospace;
  font-size:.625rem;letter-spacing:.2em;text-transform:uppercase;color:var(--ink-3)}
.cin-ref-link{display:inline-flex;align-items:center;gap:.35rem;margin-top:1.15rem;
  font-size:.8125rem;color:var(--blue-ink);text-decoration:none;text-underline-offset:3px}
.cin-ref-link:hover{text-decoration:underline}
.cin-fine{margin:0;font-size:.75rem;color:var(--ink-3);grid-column:1/-1;
  border-top:1px solid var(--line);padding-top:1.5rem}
.cin-ref-note{margin:1.4rem 0 0;font-size:.75rem;line-height:1.6;color:var(--ink-3);max-width:42ch}

/* ── The console: fixed, so the decision never scrolls out of reach ──────── */
.cin-console{position:fixed;left:0;right:0;bottom:0;z-index:40;border-top:1px solid var(--line);
  background:color-mix(in srgb,#0a0c0f 94%,transparent);
  backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);
  padding:.9rem clamp(1.25rem,5vw,4.5rem) calc(.9rem + env(safe-area-inset-bottom,0px))}
.cin-console-in{display:flex;flex-wrap:wrap;align-items:center;gap:.7rem 1.25rem}
.cin-console-line{margin:0;font-size:.75rem;line-height:1.5;color:var(--ink-3);min-width:0;flex:1 1 12rem}
.cin-console-line strong{color:var(--ink-2);font-weight:500}
.cin-actions{display:flex;align-items:center;gap:.6rem}
.cin-ghost{margin-left:auto;white-space:nowrap}
.cin-note{flex:1 1 100%;order:-1}
.cin-note textarea{display:block;width:100%;background:#101318;color:var(--ink);
  border:1px solid rgba(255,255,255,.2);border-radius:3px;padding:.7rem .85rem;
  font-family:inherit;font-size:.875rem;line-height:1.5;resize:vertical;min-height:74px}
.cin-note textarea::placeholder{color:#8b95a3}
.cin-note label{display:block;margin-bottom:.5rem;font-family:var(--font-mono),ui-monospace,monospace;
  font-size:.625rem;letter-spacing:.2em;text-transform:uppercase;color:var(--ink-3)}
.cin-btn{appearance:none;border:0;border-radius:3px;font-family:inherit;font-weight:600;
  font-size:.9375rem;line-height:1;padding:.9rem 1.5rem;cursor:pointer;display:inline-flex;
  align-items:center;justify-content:center;gap:.5rem;white-space:nowrap;transition:background .18s ease,border-color .18s ease,color .18s ease}
.cin-approve{background:var(--blue);color:#fff}
.cin-approve:hover:not(:disabled){background:#0a5ad4}
.cin-deny{background:transparent;color:var(--ink-2);border:1px solid rgba(255,255,255,.26)}
.cin-deny:hover:not(:disabled){border-color:rgba(255,255,255,.55);color:var(--ink)}
.cin-ghost{background:transparent;border:0;padding:.5rem 0;font-family:inherit;font-size:.8125rem;flex:0 0 auto;
  color:var(--ink-3);text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.cin-ghost:hover:not(:disabled){color:var(--ink)}
.cin-btn:disabled,.cin-ghost:disabled{opacity:.5;cursor:not-allowed}
.cin-alert{flex:1 1 100%;order:-2;margin:0;font-size:.8125rem;color:#ffb4b4}
/* Under the two-column breakpoint the stage becomes rail-then-screen, and the
   screen takes the whole remaining row. On a 390x844 phone that is the
   difference between a 9:16 clip at a guessed fraction of the viewport and one
   sized to the space that is genuinely free. */
@media(max-width:1023px){
  /* height, not min-height: a 1fr row only has a definite size to resolve
     the screen's height:100% against when the grid itself does. With
     min-height the row falls back to the video's intrinsic height and the clip
     runs off the bottom of the phone, behind the console. */
  .cin-stage{grid-template-rows:auto minmax(0,1fr);align-items:stretch;align-content:start;
    height:calc(100svh - var(--chrome-h))}
  .cin-video,.cin-noscreen{min-height:180px}
  /* The scroll cue costs ~50px of the screen's height and earns nothing on a
     phone, where the brief is the very next thing under the thumb anyway. */
  .cin-cue{display:none}
  .cin-title{margin-top:.24em}
  .cin-sub{margin-top:.85rem}
  .cin-stage{gap:1.35rem}
  .cin-facts{margin-top:1.05rem;gap:.4rem .7rem}
  /* The publish date is already in the console, one thumb-width from the
     button it qualifies. Repeating it here costs the screen ~20px of height. */
  .cin-facts .cin-when{display:none}
}
@media(max-width:640px){
  .cin-root{--console-h:132px;--chrome-h:48px}
  .cin-console-line{font-size:.6875rem;flex:1 1 8rem}
  .cin-actions{flex:1 1 100%}
  .cin-actions .cin-btn{flex:1 1 0}
}

/* ── Dead-link screens ───────────────────────────────────────────────────── */
.cin-dead{display:grid;place-items:center;min-height:70svh;
  padding:2rem clamp(1.25rem,5vw,4.5rem) 5rem;text-align:center}
.cin-dead h1{margin:1.5rem 0 0;font-family:var(--font-display),Georgia,serif;font-weight:400;
  font-size:clamp(2rem,5vw,3.5rem);line-height:1;letter-spacing:-.015em;color:var(--ink)}
.cin-dead p{margin:1rem auto 0;max-width:44ch;font-size:.9375rem;line-height:1.65;color:var(--ink-2)}
.cin-dead-icon{color:var(--ink-3)}

/* ── Motion. Declared ONLY inside no-preference, so a reduced-motion viewer
      gets the identical composition with zero animation and no transform, not
      a shortened one. Transform and opacity only: nothing here can trigger
      layout. ─────────────────────────────────────────────────────────────── */
@media (prefers-reduced-motion: no-preference){
  .cin-rise{opacity:0;transform:translateY(16px);
    animation:cin-rise .7s cubic-bezier(.16,1,.3,1) forwards}
  .cin-d1{animation-delay:.04s}
  .cin-d2{animation-delay:.13s}
  .cin-d3{animation-delay:.22s}
  .cin-d4{animation-delay:.31s}
  .cin-screen{opacity:0;animation:cin-fade .95s cubic-bezier(.16,1,.3,1) .08s forwards}
}
@keyframes cin-rise{to{opacity:1;transform:none}}
@keyframes cin-fade{from{opacity:0;transform:scale(.985)}to{opacity:1;transform:none}}
`;
