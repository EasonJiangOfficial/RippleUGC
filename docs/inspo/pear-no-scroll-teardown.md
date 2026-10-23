# pear.no — how the scroll experience is actually built

Teardown date: 2026-08-25. Target: `https://pear.no/#top` (Pear AS, Oslo — an SEO/software
agency). Captured for the RippleUGC landing-page redesign (Sift Q `54abc2aa`) as the owner's
reference for "complex cool scrolling effects".

**Method (no third-party scraper).** `curl` for the HTML/CSS/JS bundle, then a local
**Playwright + Chromium** script that loaded the real page, instrumented `getContext` before
boot, scrolled to 17 evenly-spaced positions at 1440x900, screenshotted each, and logged every
network request. Everything below is measured from that run or read out of their shipped
bundle — nothing is inferred from marketing copy.

---

## TL;DR — the one-sentence answer

It is a **pre-rendered image sequence scrubbed by scroll position**, drawn through a **single
hand-written WebGL fragment shader** that does all the transitions, with **real DOM text pinned
on top**. There is no 3D engine, no scroll library, and almost no video.

---

## 1. What is NOT there (this surprised me)

Measured by grepping their production bundle. All of these return **zero hits**:

| Absent | Hits |
|---|---|
| GSAP / ScrollTrigger / ScrollSmoother | 0 |
| Lenis / Locomotive (smooth-scroll libs) | 0 |
| three.js (`THREE`, `WebGLRenderer`) | 0 |
| Lottie | 0 |
| CSS `animation-timeline` / `scroll-timeline` | 0 |

The entire experience ships as **one 324 KB JS file** (`/assets/index-BhJdAf8K.js`) plus a
62 KB stylesheet. React is in there (58 matches) but only for view composition; the scroll
engine is hand-rolled.

**Takeaway:** the wow factor is art direction plus one clever mechanism, not a heavy stack.

---

## 2. The core mechanism: scroll-scrubbed webp frame sequences

### The assets
My network log caught **254 `.webp` frames** during one pass. URL shape, straight from the
bundle:

```js
`/films/model/${name}/${bucket}/f_${String(i + 1).padStart(3, "0")}.webp?r=13`
// → https://pear.no/films/model/renaissance/1440/f_038.webp?r=13
```

Every scene is a folder of numbered stills. Sequences and their real frame counts, read out of
their init calls:

| Sequence | Frames |
|---|---|
| `/films/model/renaissance` | **362** |
| `/films/flysky` | 121 |
| `/films/trans` | 121 |
| `/films/plan` | 121 |
| `/films/tree` | 121 |
| `/films/coda` | 89 |
| `/films/model/v28`, `/films/model/scaffold_expand` | (smaller, same pattern) |

That is roughly **950+ pre-rendered stills**. One `renaissance` frame at 1440 weighs **33 KB**
— so the whole 362-frame scene is ~12 MB, streamed progressively, never all at once.

### Responsive buckets
```js
matchMedia("(max-width: 820px)").matches ? "/768" : ""   // mobile gets a 768-wide folder
```
Phones download a smaller frame set. Canvas backing store is capped too:
`Math.min(devicePixelRatio, innerWidth <= 720 ? 1.5 : 2)`.

### The scroll runway — the trick that makes it feel long
```css
.stage { height: 5350vh; position: relative }   /* 53.5 screens tall */
.stage { height: 7300vh }                       /* 73 screens tall */
.sticky { position: sticky }
```
A **sticky canvas inside an enormously tall spacer**. The canvas holds still in the viewport
while ~53–73 screens of scroll distance pass beneath it. `scrollY` within that range maps to a
frame index. This is the whole "the page stopped and became a movie" illusion — two
`position: sticky` pins, nothing more exotic.

### The loop
```
requestAnimationFrame → read window.scrollY → getBoundingClientRect on the stage
  → normalise to 0..1 progress → pick frame index → upload texture → set shader uniforms → draw
```
Measured call counts in the bundle: `scrollY` x8, `getBoundingClientRect` x8,
`requestAnimationFrame` x3. That is the entire scroll engine. **No IntersectionObserver, no
scroll event listeners, no ResizeObserver.**

---

## 3. Progressive frame loading — the smartest single detail

Frames are not fetched 1, 2, 3… They use a **dyadic (binary-refinement) order**:

```js
function order(count, start = 0) {
  const out = [], seen = new Set();
  for (let step = 32; step >= 1; step >>= 1)      // 32, 16, 8, 4, 2, 1
    for (let a = 0; a < count; a += step) {
      const i = start + a;
      if (!seen.has(i)) { seen.add(i); out.push(i); }
    }
  return out;
}
```

Every 32nd frame loads first, then every 16th, then 8th… So the sequence is **coarsely
scrubbable almost immediately** and sharpens as more frames land. A user who scrolls fast never
sees a hole; a user who lingers gets full smoothness. Decode discipline alongside it:
`new Image()` + `await img.decode()` + `fetchPriority` hints + `AbortController` to cancel
fetches for scenes you have scrolled away from.

**This is the single most portable idea in the whole teardown.**

---

## 4. The WebGL layer — where the "impossible" transitions come from

One `<canvas>`, WebGL context, **2 shader programs**, a fullscreen quad (`drawArrays` x2),
textures uploaded with `texImage2D` / `texSubImage2D`, `LINEAR` filtering, `CLAMP_TO_EDGE`.

The shader is driven by ~**40 `uniform1f` + 14 `uniform2f`** calls per frame. Their uniform
names are self-documenting — this list *is* the effects menu:

| Uniform | Effect on screen |
|---|---|
| `uPan`, `uPanY`, `uPanPx`, `uPanG`, `uPanE`, `uPanEY` | camera drift across the still |
| `uZoom`, `uZoomE` | push-in / pull-back |
| `uSpin` | rotation |
| `uMBlur` | motion blur when scrolling fast — why it feels buttery |
| `uDot` | **halftone dot pattern** (the dissolving dot-clouds) |
| `uSeam`, `uSeamSoft`, `uSplit`, `uBurnY` | the burn / tear / split scene transitions |
| `uGlow`, `uScrim`, `uFlat` | glow, darkening scrim, flatten |
| `uPlateZ`, `uReelZ` | depth offsets between stacked layers |
| `uT`, `uTime`, `uEnd`, `uCoda`, `uEdgeBl` | timeline, end sequence, edge bleed |

Composition primitives counted in the shader source: `mix()` x74, `smoothstep()` x32,
`clamp()` x17, `fract()` x7. Terminal lines look like:

```glsl
gl_FragColor = vec4(mix(A, B, k), 1.0);          // A and B are two frame textures
gl_FragColor = vec4(mix(A, B, progress), 1.0);
```

So: **two frame textures cross-faded through a dither/threshold mask.** That's the painting
dissolving into dots, and the page burning away into the orchard. Two 2-D images and a mask —
no geometry, no lighting, no 3-D scene.

There is also a small `getContext("2d")` canvas x2 used separately (grain / dither texture
generation).

---

## 5. Video: almost none

Only **two** real videos on the whole site:

- `/films/signal.mp4` — **11.3 MB**, hero loop, `autoplay muted playsinline`
- `/films/footer-loop.mp4` — footer, `preload="none"`, starts at `opacity: 0`

Both were `paused: true, currentTime: 0, opacity: 0` in my instrumented run — they are
decoration that fades in, **not** the scroll mechanism. Everything that appears to "play" as
you scroll is the frame-scrub.

**Why frames instead of one video:** you cannot reliably scrub an `<video>` backwards or
frame-accurately across browsers (especially iOS Safari). A webp sequence gives exact,
bidirectional, jitter-free control. That is the trade: more bytes, total control.

---

## 6. Typography and the DOM layer

Text is **real DOM on top of the canvas** — good for SEO and accessibility, which matters for
an agency selling SEO.

- Headlines are **pre-split into spans**: 348 x `class="ch"` (per-character), 85 x `class="wd"`
  (per-word), 21 x `class="ln"` (per-line). Staggered transition delays on those spans produce
  the letter-by-letter reveals.
- Fonts, all self-hosted woff2 (6 files): **Flecha** (S/M/L optical sizes, Light + Regular) for
  the editorial serif and the italic "signing" flourish; **GT Standard Mono** for the small
  technical labels (`THE MODEL`, `THE WORK`, `THE TERMS`, `QUESTIONS`, `82%`).
- The blueprint furniture — thin white rules, tick marks, corner sparkles, the left-rail chapter
  labels — is plain DOM/SVG. Cheap to build, and it is what ties every scene into one
  "architect's drawing" world.
- Accessibility: a `prefers-reduced-motion: reduce` block exists, but it only disables the
  chrome/overlay animations. The frame-scrub itself is not disabled.

---

## 7. Scene-by-scene, from my 17 screenshots

| Scroll % | What is on screen |
|---|---|
| 0% | Hero: blurred blue sky video, `Pear makes you appear.` in Flecha, APPLY button |
| ~6% | Fade to black; `THE MODEL` rail label; `We build it.` |
| ~12% | Full black — the deliberate empty beat between chapters |
| ~19% | Blue dust/particle wipe (halftone dither at full strength) |
| ~25% | `THE WORK`: halftone dot-clouds resolving on flat blue |
| ~31% | Renaissance painting: workers on scaffolding raising a golden pear dome |
| ~37% | Camera push-in — a figure holding an architectural blueprint |
| ~44% | Aerial plan view of the dome, aged-paper grade, `THE TERMS` |
| ~50% | `No fees. A share of the upside.` over the framed plan, dither bleeding in |
| ~62% | Pear orchard: `Asked before signing` with italic flourish, halftone cloud |
| ~75% | `QUESTIONS` — orchard holds while text rotates through |
| ~87% | `THE APPLICATION`: glassmorphic form floating in the orchard sky, light motes |
| 100% | Black footer, `pear.` wordmark, org number, `INFO@PEAR.NO` |

The rhythm worth stealing: **loud scene → black beat → loud scene.** The empty black frames are
not filler, they are pacing, and they make the next reveal land.

---

## 8. What this would cost us to reproduce

**Cheap (code):** the mechanism is a weekend. Sticky canvas in a tall spacer, `scrollY` →
frame index, dyadic preload, one cross-fade + dither shader.

**Expensive (art):** ~950 bespoke pre-rendered frames of commissioned-looking classical
artwork with real camera moves. That is the moat, not the JavaScript.

**Realistic path for RippleUGC's landing page:**
1. Pick 2–3 hero moments, not 8 chapters. Generate/shoot a short camera move per moment.
2. Export each as 60–120 webp frames at 2 widths (1440 + 768). Budget ~30–40 KB/frame.
3. One sticky canvas, `scrollY` → frame index, dyadic preload order, `img.decode()` before use.
4. Start with a 2-D canvas cross-fade; add the dither/halftone shader only if the plain fade
   looks flat.
5. Keep every headline as real DOM, split into character spans for staggered reveals.
6. Mobile: fewer frames, smaller bucket, and a static poster fallback under reduced-motion.

⚠️ Weight discipline: their hero video alone is 11.3 MB. We are a conversion page, not an
agency showpiece — frames must be lazily streamed and the first paint must not wait on them.

---

## 9. Reproducing the capture

Screenshots live in the session scratchpad (`.../scratchpad/pear/frames/f00..f16.png`, 14 MB)
and are **not committed**. To regenerate against any reference site:

```js
// node capture.mjs — needs playwright + /Applications/Chromium.app
const { chromium } = require("playwright");
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium", headless: true });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
p.on("request", r => reqs.push(r.url()));                       // asset inventory
await p.addInitScript(() => {                                    // catch canvas type at boot
  window.__ctx = []; const o = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (t, ...a) { window.__ctx.push(t); return o.call(this, t, ...a); };
});
await p.goto(URL, { waitUntil: "networkidle" });
const H = await p.evaluate(() => document.documentElement.scrollHeight - innerHeight);
for (let i = 0; i <= 16; i++) {                                  // 17 evenly-spaced frames
  await p.evaluate(y => scrollTo(0, y), Math.round(H * i / 16));
  await p.waitForTimeout(900);
  await p.screenshot({ path: `frames/f${String(i).padStart(2, "0")}.png` });
}
```

Then mine the bundle directly:
```bash
curl -sL https://pear.no/ -o index.html
curl -sL https://pear.no/assets/index-<hash>.js -o bundle.js
grep -oE 'uniform float u[A-Za-z]+' bundle.js | sort -u     # the effects menu
grep -oE '\{height:[0-9]+vh' styles.css | sort -u           # the scroll runway
```
